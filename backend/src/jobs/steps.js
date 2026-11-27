'use strict';

function stepPersist(handle, key, meta = {}) {
  return async (rec) => {
    handle.update((job) => {
      const prev = job.steps[key] || {};
      const next = { ...prev, ...meta, status: rec.status, hash: rec.hash, nonce: rec.nonce };
      if (rec.raw !== undefined) next.raw = rec.raw;
      if (rec.dryRun) next.dryRun = true;
      if (rec.receipt) {
        next.blockNumber = Number(BigInt(rec.receipt.blockNumber ?? 0));
        next.gasUsed = Number(BigInt(rec.receipt.gasUsed ?? 0));
      }
      if (rec.status === 'mined' && !prev.minedAt) next.minedAt = Date.now();
      job.steps[key] = next;
    });
  };
}

const stepDone = (job, key) => Boolean(job.steps[key] && job.steps[key].status === 'mined');

function pendingSteps(job) {
  return Object.entries(job.steps)
    .filter(([, s]) => (s.status === 'signed' || s.status === 'sent') && s.raw)
    .map(([key, s]) => ({ key, raw: s.raw, hash: s.hash, nonce: s.nonce }));
}

// Skip a mined step; resend one left signed/sent (its raw tx may still land,
// and re-signing would burn a second nonce and pay twice); otherwise send fresh.
// A dry-run step has no raw, so it is simply signed again and nothing is broadcast.
async function runStep(ctx, handle, key, { wallet, tx, kind = 'trade', priority = 1, reconcile }) {
  const s = handle.get().steps[key];
  if (s && s.status === 'mined') return { skipped: true, hash: s.hash };
  const persist = stepPersist(handle, key, { kind, from: wallet.address });
  if (s && (s.status === 'signed' || s.status === 'sent') && s.raw) {
    return ctx.sender.resend({ address: wallet.address, raw: s.raw, hash: s.hash, nonce: s.nonce, kind, priority, persist, reconcile });
  }
  return ctx.sender.send({ wallet, tx, kind, priority, persist, reconcile });
}

function clearStep(handle, key) { handle.update((job) => { delete job.steps[key]; }); }

module.exports = { stepPersist, stepDone, pendingSteps, runStep, clearStep };
