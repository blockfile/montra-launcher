'use strict';
const { Transaction, keccak256 } = require('ethers');
const { ROUTER } = require('../montra/abi');
const { latestBlock } = require('../montra/call');
const { pendingSteps, isPending } = require('./steps');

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
 * later block never has an earlier time, so once the latest block is past it those bytes can
 * only revert. That verdict is only ever drawn from the bytes themselves: the step must be a
 * trade, its hash must be its raw's, the raw must decode as swapExactIn, and the deadline the
 * job recorded must be the one the bytes carry. Anything else is null (never dead this way).
 */
function tradeDeadline(step) {
  if (!step || step.kind !== 'trade' || !Number.isSafeInteger(step.deadline) || typeof step.raw !== 'string') return null;
  try {
    if (keccak256(step.raw) !== step.hash) return null;
    const signed = ROUTER.decodeFunctionData('swapExactIn', Transaction.from(step.raw).data)[0].deadline;
    return BigInt(step.deadline) === BigInt(signed) ? step.deadline : null;
  } catch {
    return null;
  }
}

/**
 * Refuse to start a new send from `accounts` while an earlier job still has a
 * signed/sent transaction (with raw) from one of them that may yet land.
 * A job that failed on 'unconfirmed' is no longer running, so the runner lock
 * does not cover it, and balances cannot see a transfer still in the inbox.
 *
 * "Dead" = neither a receipt nor a transaction-by-hash exists, and either
 * - the account nonce (read FIRST) is above the step's nonce: another send took it
 *   ('dropped', terminal for its job: a later job may have replaced it); or
 * - the step is a trade and the latest block (read before the receipt, like the count) is
 *   past the deadline its bytes carry: they can only revert ('expired', which its job
 *   re-quotes and re-signs; an expired trade cannot land).
 * Reads come from several nodes and can lag, so one dead verdict never drops: it stamps
 * deadSeenAt and blocks. Only a second dead verdict at least DROP_CONFIRM_MS later drops
 * the step. Any other verdict clears the stamp. Any read error blocks (fail closed).
 */
async function assertNoPendingSends(ctx, user, accounts) {
  const wanted = new Set(accounts.map((a) => a.toLowerCase()));
  const now = ctx.now();
  const writes = []; // { jobId, key, hash, apply(step) }
  const blockers = [];
  let blockTime = null; // the latest block's time, read once, before the first trade's receipt
  try {
    for (const job of ctx.jobs.list(user, { limit: Infinity })) {
      for (const { key, hash, nonce } of pendingSteps(job)) {
        const step = job.steps[key];
        if (!wanted.has(String(step.from || '').toLowerCase())) continue;
        // Count first: anything that lands after this read shows up as a receipt below.
        const count = BigInt(await ctx.read.call('eth_getTransactionCount', [step.from, 'latest']));
        // The block time likewise: a trade landing after this read lands at a later time.
        const deadline = tradeDeadline(step);
        if (deadline !== null && blockTime === null) blockTime = (await latestBlock(ctx.read)).timestamp;
        const receipt = await ctx.read.call('eth_getTransactionReceipt', [hash]);
        const known = await ctx.read.call('eth_getTransactionByHash', [hash]);
        const unseen = !receipt && !known;
        const replaced = unseen && count > BigInt(nonce);
        const expired = unseen && deadline !== null && blockTime > deadline;
        const write = (apply) => writes.push({ jobId: job.id, key, hash, apply });
        if (!replaced && !expired) {
          const when = deadline !== null ? ` It is a trade with deadline ${deadline} (block time): once the chain is past it with no receipt, it can only revert and this check clears it.` : '';
          blockers.push(`Job ${job.id} has a ${step.kind} from ${step.from} that may still land or has not been recorded (tx ${hash}). Resume that job first.${when}`);
          if (step.deadSeenAt !== undefined) write((s) => { delete s.deadSeenAt; });
        } else if (step.deadSeenAt === undefined) {
          write((s) => { s.deadSeenAt = now; });
          blockers.push(`Checking an earlier send of job ${job.id} (tx ${hash}); try again in 15 s.`);
        } else if (now - step.deadSeenAt >= DROP_CONFIRM_MS) {
          write((s) => { if (replaced) s.status = 'dropped'; else { s.status = 'expired'; s.expiredAt = now; } });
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
 * For a trade job: of the steps under `keys` left signed/sent, mark 'expired' each one whose
 * bytes are past their deadline (tradeDeadline) with no receipt and no transaction by hash, on
 * one check and again on a second DROP_CONFIRM_MS later (the guard's two-phase rule, with the
 * job waiting instead of the operator). The block time is read before each receipt. A read
 * error means "not dead". Returns the keys marked; the job then re-quotes and re-signs them.
 */
async function expireDeadTrades(ctx, handle, keys) {
  async function deadNow() {
    const out = [];
    const steps = handle.get().steps;
    let blockTime = null;
    for (const key of keys) {
      const s = steps[key];
      if (!isPending(s)) continue;
      const deadline = tradeDeadline(s);
      if (deadline === null) continue;
      try {
        if (blockTime === null) blockTime = (await latestBlock(ctx.read)).timestamp;
        if (!(blockTime > deadline)) continue;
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
 * the step's bytes and their hash has no receipt. Montra refuses a used or in-flight nonce
 * before it runs a send (docs 2162, 2230, 2232), so an Expired run means these exact bytes were
 * run past their deadline with their nonce still free: they can only revert. False otherwise
 * (the step is left as it was, pending).
 */
async function expiredOnResend(ctx, handle, key, step, err) {
  if (!err || err.name !== 'SendError' || !err.revert || err.revert.name !== 'Expired' || !step || !step.hash) return false;
  let receipt;
  try { receipt = await ctx.read.call('eth_getTransactionReceipt', [step.hash]); } catch { return false; }
  if (receipt) return false;
  markExpired(ctx, handle, key, step.hash);
  const now = handle.get().steps[key];
  return Boolean(now && now.status === 'expired' && now.hash === step.hash);
}

module.exports = { assertNoPendingSends, assertSendsOpen, sendsClosedReason, tradeDeadline, expireDeadTrades, expiredOnResend, DROP_CONFIRM_MS };
