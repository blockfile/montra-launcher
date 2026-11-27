'use strict';
const { Transaction, keccak256, toQuantity } = require('ethers');
const { ROUTER } = require('../montra/abi');
const { latestBlock } = require('../montra/call');
const { pendingSteps, isPending, recordLanded } = require('./steps');

const DROP_CONFIRM_MS = 15_000;
const conflict = (message) => Object.assign(new Error(message), { status: 409 });

// Why Montra's /health (ctx.rpcHealth) says a send would not be taken now, or null when it
// would: sends.enabled must be true and sends.reason null (docs 2255, facts §5.4). An
// unreadable /health is a reason too (fail closed).
function sendsClosedReason(health) {
  const sends = health && health.sends;
  if (health && health.ok && sends && sends.enabled === true && !sends.reason) return null;
  return (sends && sends.reason) || (health && health.reason) || 'sends are switched off';
}

// The route-level gate before a fund, sweep or sell starts or resumes: a plain 409, nothing signed.
async function assertSendsOpen(ctx) {
  let health = null;
  try { health = await ctx.rpcHealth(); } catch (err) { health = { ok: false, sends: null, reason: err.message }; }
  const why = sendsClosedReason(health);
  if (why) throw conflict(`The Montra RPC is not accepting sends right now (${why}). Nothing was started; try again once its /health shows sends enabled.`);
}

/**
 * The on-chain deadline (block time, seconds) of a trade step's signed bytes, or null.
 * A swapExactIn reverts Expired once block.timestamp is past its deadline (docs 1507), and a
 * later block never has an earlier time. That verdict is only ever drawn from the bytes
 * themselves: the step must be a trade, its hash must be its raw's, the raw must decode as
 * swapExactIn, and the deadline, nonce and sender the job recorded must be the ones the bytes
 * carry. Anything else is null (never dead this way).
 */
function tradeDeadline(step) {
  if (!step || step.kind !== 'trade' || !Number.isSafeInteger(step.deadline) || typeof step.raw !== 'string') return null;
  try {
    if (keccak256(step.raw) !== step.hash) return null;
    const tx = Transaction.from(step.raw);
    if (tx.nonce !== step.nonce || !tx.from || tx.from.toLowerCase() !== String(step.from).toLowerCase()) return null;
    const signed = ROUTER.decodeFunctionData('swapExactIn', tx.data)[0].deadline;
    return BigInt(step.deadline) === BigInt(signed) ? step.deadline : null;
  } catch {
    return null;
  }
}

/**
 * True when the step's nonce was still unused at `block`: the account's transaction count read
 * pinned to that block number is at most the nonce. Once that block is past a trade's deadline,
 * the nonce being free there means the trade did not land by then and can only revert later.
 * A count above the nonce means nonce N was used, by these bytes or another send: never dead
 * by deadline. A step with no account or nonce is never free; a read error throws (the caller
 * treats it as "not dead").
 */
async function nonceUnusedAt(ctx, step, block) {
  if (!step || !step.from || !Number.isSafeInteger(step.nonce)) return false;
  const count = BigInt(await ctx.read.call('eth_getTransactionCount', [step.from, toQuantity(block.number)]));
  return count <= BigInt(step.nonce);
}

/**
 * Refuse to start a new send from `accounts` while an earlier job still has a
 * signed/sent transaction (with raw) from one of them that may yet land.
 * A job that failed on 'unconfirmed' is no longer running, so the runner lock
 * does not cover it, and balances cannot see a transfer still in the inbox.
 *
 * The latest block B is read FIRST, once. Each account's count is then read pinned to B's
 * number, before the step's receipt: anything that lands after B shows up as a receipt below.
 * "Dead" = neither a receipt nor a transaction-by-hash exists, and either
 * - the count at B is above the step's nonce: another send took it; or
 * - the step is a trade, B is past the deadline its bytes carry, and the count at B is at most
 *   its nonce: the nonce was still unused at a block already past the deadline, so those bytes
 *   can only revert. (A count above the nonce is never dead this way: the first rule applies.)
 * Either way the step is retired as 'dropped', on behalf of the new job: terminal for its own
 * job, since the new job may be its replacement (a replacement sell, say), so the old job's
 * Resume never trades it again. A trade job's own Resume re-quotes instead (expireDeadTrades).
 * Reads come from several nodes and can lag, so one dead verdict never drops: it stamps
 * deadSeenAt and blocks. Only a second dead verdict at least DROP_CONFIRM_MS later drops
 * the step. Any other verdict clears the stamp. Any read error blocks (fail closed).
 */
async function assertNoPendingSends(ctx, user, accounts) {
  const wanted = new Set(accounts.map((a) => a.toLowerCase()));
  const now = ctx.now();
  const writes = []; // { jobId, key, hash, apply(step) }
  const blockers = [];
  let block = null; // the latest block, read once, before the first count
  try {
    for (const job of ctx.jobs.list(user, { limit: Infinity })) {
      for (const { key, hash, nonce } of pendingSteps(job)) {
        const step = job.steps[key];
        if (!wanted.has(String(step.from || '').toLowerCase())) continue;
        if (block === null) block = await latestBlock(ctx.read);
        // Pinned to B, not 'latest': a trade that lands after B lands at a later time, and shows
        // up as a receipt below.
        const count = BigInt(await ctx.read.call('eth_getTransactionCount', [step.from, toQuantity(block.number)]));
        const deadline = tradeDeadline(step);
        const receipt = await ctx.read.call('eth_getTransactionReceipt', [hash]);
        const known = await ctx.read.call('eth_getTransactionByHash', [hash]);
        const unseen = !receipt && !known;
        const used = count > BigInt(nonce);
        const replaced = unseen && used;
        const expired = unseen && !used && deadline !== null && block.timestamp > deadline;
        const write = (apply) => writes.push({ jobId: job.id, key, hash, apply });
        if (!replaced && !expired) {
          const when = deadline !== null ? ` It is a trade with deadline ${deadline} (block time): once the chain is past it with no receipt, it can only revert and this check clears it.` : '';
          blockers.push(`Job ${job.id} has a ${step.kind} from ${step.from} that may still land or has not been recorded (tx ${hash}). Resume that job first.${when}`);
          if (step.deadSeenAt !== undefined) write((s) => { delete s.deadSeenAt; });
        } else if (step.deadSeenAt === undefined) {
          write((s) => { s.deadSeenAt = now; });
          blockers.push(`Checking an earlier send of job ${job.id} (tx ${hash}); try again in 15 s.`);
        } else if (now - step.deadSeenAt >= DROP_CONFIRM_MS) {
          write((s) => { s.status = 'dropped'; });
        } else {
          blockers.push(`Checking an earlier send of job ${job.id} (tx ${hash}); try again in 15 s.`);
        }
      }
    }
  } catch {
    throw conflict('could not verify earlier sends; try again');
  }
  for (const w of writes) {
    ctx.jobs.update(user, w.jobId, (j) => {
      const s = j.steps[w.key];
      if (s && s.hash === w.hash && (s.status === 'signed' || s.status === 'sent')) w.apply(s);
    });
  }
  if (blockers.length) throw conflict(blockers[0]);
}

function markExpired(ctx, handle, key, hash) {
  handle.update((j) => {
    const s = j.steps[key];
    if (s && s.hash === hash && isPending(s)) { s.status = 'expired'; s.expiredAt = ctx.now(); }
  });
}

/**
 * For a trade job's own Resume: of the steps under `keys` left signed/sent, mark 'expired' each
 * one that is dead by its deadline, on one check and again on a second DROP_CONFIRM_MS later (the
 * guard's two-phase rule, with the job waiting instead of the operator). Each check reads the
 * latest block B first. A step is dead when B is past the deadline its bytes carry
 * (tradeDeadline), its account's count pinned to B is at most its nonce (nonceUnusedAt), and it
 * has no receipt and no transaction by hash. A count above the nonce means the nonce was used:
 * never expired; its receipt, if visible, is recorded (recordLanded), and otherwise the step is
 * left pending. A read error means "not dead". Returns the keys marked; the job then re-quotes
 * and re-signs them.
 */
async function expireDeadTrades(ctx, handle, keys) {
  async function deadNow() {
    const out = [];
    let block = null;
    for (const key of keys) {
      const s = handle.get().steps[key];
      if (!isPending(s)) continue;
      const deadline = tradeDeadline(s);
      if (deadline === null) continue;
      try {
        if (block === null) block = await latestBlock(ctx.read);
        if (!(block.timestamp > deadline)) continue;
        if (!(await nonceUnusedAt(ctx, s, block))) {
          // Nonce N was used by block B: by these bytes (landed, the receipt not visible yet on
          // this node) or by another send. Never re-signed from here.
          if (!(await recordLanded(ctx, handle, key))) {
            handle.log(`${key}: the nonce ${s.nonce} of tx ${s.hash} was used by block ${block.number}, but no receipt is visible yet; it is not re-signed. Resume again once the receipt shows.`);
          }
          continue;
        }
        if (await ctx.read.call('eth_getTransactionReceipt', [s.hash])) continue;
        if (await ctx.read.call('eth_getTransactionByHash', [s.hash])) continue;
      } catch {
        continue;
      }
      out.push({ key, hash: s.hash, deadline });
    }
    return out;
  }
  const first = await deadNow();
  if (!first.length) return [];
  handle.log(`${first.length} trade(s) are past their deadline with no receipt; checking again in ${DROP_CONFIRM_MS / 1000} s before re-quoting them.`);
  await ctx.sleep(DROP_CONFIRM_MS);
  const again = new Set((await deadNow()).map((d) => `${d.key} ${d.hash}`));
  const dead = first.filter((d) => again.has(`${d.key} ${d.hash}`));
  for (const d of dead) {
    markExpired(ctx, handle, d.key, d.hash);
    handle.log(`${d.key}: tx ${d.hash} expired (deadline ${d.deadline}) with no receipt; it can only revert, so it is re-quoted and re-signed.`);
  }
  return dead.map((d) => d.key);
}

/**
 * True, after marking the step 'expired', when `err` is Montra's Expired answer to a resend of
 * the step's bytes and the read node agrees they are dead, by the rule expireDeadTrades uses:
 * the latest block B (read first) is past the deadline the bytes carry (tradeDeadline), the
 * nonce was still unused at B (the count pinned to it: nonceUnusedAt), and the hash has no
 * receipt and no transaction. Montra's answer alone is not enough. A trade that succeeded landed
 * in a block whose time is at or before its deadline, and only a B past the deadline is sure to
 * be at or after that block; a lagging B from before it shows the nonce unused. False otherwise,
 * and on any read error: the step is left as it was, pending, and a later Resume's
 * expireDeadTrades settles it.
 */
async function expiredOnResend(ctx, handle, key, step, err) {
  if (!err || err.name !== 'SendError' || !err.revert || err.revert.name !== 'Expired' || !step || !step.hash) return false;
  try {
    const block = await latestBlock(ctx.read);
    const deadline = tradeDeadline(step);
    if (deadline === null || !(block.timestamp > deadline)) return false;
    if (!(await nonceUnusedAt(ctx, step, block))) return false;
    if (await ctx.read.call('eth_getTransactionReceipt', [step.hash])) return false;
    if (await ctx.read.call('eth_getTransactionByHash', [step.hash])) return false;
  } catch {
    return false;
  }
  markExpired(ctx, handle, key, step.hash);
  const now = handle.get().steps[key];
  return Boolean(now && now.status === 'expired' && now.hash === step.hash);
}

module.exports = { assertNoPendingSends, assertSendsOpen, sendsClosedReason, tradeDeadline, expireDeadTrades, expiredOnResend, DROP_CONFIRM_MS };
