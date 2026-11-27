'use strict';
const { pendingSteps } = require('./steps');

const DROP_CONFIRM_MS = 15_000;
const conflict = (message) => Object.assign(new Error(message), { status: 409 });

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

module.exports = { assertNoPendingSends, DROP_CONFIRM_MS };
