'use strict';
const { pendingSteps } = require('./steps');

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
 * Refuse to start a new send from `accounts` while an earlier job still has a
 * signed/sent transaction (with raw) from one of them that may yet land.
 * A job that failed on 'unconfirmed' is no longer running, so the runner lock
 * does not cover it, and balances cannot see a transfer still in the inbox.
 *
 * "Dead" = account nonce (read FIRST) is above the step's nonce, and neither a
 * receipt nor a transaction-by-hash exists. Reads come from several nodes and
 * can lag, so one dead verdict never drops: it stamps deadSeenAt and blocks.
 * Only a second dead verdict at least DROP_CONFIRM_MS later drops the step.
 * Any other verdict clears the stamp. Any read error blocks (fail closed).
 */
async function assertNoPendingSends(ctx, user, accounts) {
  const wanted = new Set(accounts.map((a) => a.toLowerCase()));
  const now = ctx.now();
  const writes = []; // { jobId, key, hash, apply(step) }
  const blockers = [];
  try {
    for (const job of ctx.jobs.list(user, { limit: Infinity })) {
      for (const { key, hash, nonce } of pendingSteps(job)) {
        const step = job.steps[key];
        if (!wanted.has(String(step.from || '').toLowerCase())) continue;
        // Count first: anything that lands after this read shows up as a receipt below.
        const count = BigInt(await ctx.read.call('eth_getTransactionCount', [step.from, 'latest']));
        const receipt = await ctx.read.call('eth_getTransactionReceipt', [hash]);
        const known = await ctx.read.call('eth_getTransactionByHash', [hash]);
        const write = (apply) => writes.push({ jobId: job.id, key, hash, apply });
        if (receipt || known || count <= BigInt(nonce)) {
          blockers.push(`Job ${job.id} has a ${step.kind} from ${step.from} that may still land or has not been recorded (tx ${hash}). Resume that job first.`);
          if (step.deadSeenAt !== undefined) write((s) => { delete s.deadSeenAt; });
        } else if (step.deadSeenAt === undefined) {
          write((s) => { s.deadSeenAt = now; });
          blockers.push(`Checking an earlier send (tx ${hash}); try again in 15 s.`);
        } else if (now - step.deadSeenAt >= DROP_CONFIRM_MS) {
          write((s) => { s.status = 'dropped'; });
        } else {
          blockers.push(`Checking an earlier send (tx ${hash}); try again in 15 s.`);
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

module.exports = { assertNoPendingSends, assertSendsOpen, sendsClosedReason, DROP_CONFIRM_MS };
