'use strict';
const { pendingSteps } = require('./steps');

const conflict = (message) => Object.assign(new Error(message), { status: 409 });

/**
 * Refuse to start a new send from `accounts` while an earlier job still has a
 * signed/sent transaction (with raw) from one of them that may yet land.
 * A job that failed on 'unconfirmed' is no longer running, so the runner lock
 * does not cover it, and balances cannot see a transfer still in the inbox.
 *
 * Provably dead = no receipt AND nonce below the account's latest nonce
 * (that nonce was used by another mined tx). Those are marked 'dropped'.
 * Anything else, including any read error, blocks (fail closed).
 */
async function assertNoPendingSends(ctx, user, accounts) {
  const wanted = new Set(accounts.map((a) => a.toLowerCase()));
  const dead = [];
  try {
    for (const job of ctx.jobs.list(user, { limit: Infinity })) {
      for (const { key, hash, nonce } of pendingSteps(job)) {
        const step = job.steps[key];
        const from = String(step.from || '').toLowerCase();
        if (!wanted.has(from)) continue;
        const receipt = await ctx.read.call('eth_getTransactionReceipt', [hash]);
        if (receipt) throw conflict(`Job ${job.id} has a ${step.kind} from ${step.from} that may still land or has not been recorded (tx ${hash}). Resume that job first.`);
        const latest = BigInt(await ctx.read.call('eth_getTransactionCount', [step.from, 'latest']));
        if (BigInt(nonce) >= latest) throw conflict(`Job ${job.id} has a ${step.kind} from ${step.from} that may still land or has not been recorded (tx ${hash}). Resume that job first.`);
        dead.push({ jobId: job.id, key, hash });
      }
    }
  } catch (err) {
    if (err.status === 409) throw err;
    throw conflict('could not verify earlier sends; try again');
  }
  for (const d of dead) {
    ctx.jobs.update(user, d.jobId, (j) => {
      const s = j.steps[d.key];
      if (s && s.hash === d.hash && (s.status === 'signed' || s.status === 'sent')) s.status = 'dropped';
    });
  }
}

module.exports = { assertNoPendingSends };
