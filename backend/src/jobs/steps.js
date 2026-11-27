'use strict';

function stepPersist(handle, key) {
  return async (rec) => {
    handle.update((job) => {
      const prev = job.steps[key] || {};
      const next = { ...prev, status: rec.status, hash: rec.hash, nonce: rec.nonce };
      if (rec.raw !== undefined) next.raw = rec.raw;
      if (rec.dryRun) next.dryRun = true;
      if (rec.receipt) {
        next.blockNumber = Number(BigInt(rec.receipt.blockNumber ?? 0));
        next.gasUsed = Number(BigInt(rec.receipt.gasUsed ?? 0));
      }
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

module.exports = { stepPersist, stepDone, pendingSteps };
