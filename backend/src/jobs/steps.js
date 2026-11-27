'use strict';

// Failures that, with maybeSent false, prove these bytes never left (docs 2218: but for
// not-posted, a refused send sent nothing). 'exhausted' is a send that gave up after repeated
// wait refusals; 'never-resend' is nonce-pending answered to bytes never posted; 'off' is a
// bare -32003, sending switched off. 'unknown' is never here: it may have been posted.
const REFUSED = new Set(['permanent', 'revert', 'funds', 'barred', 'exhausted', 'never-resend', 'off']);

// What a step records about one set of signed bytes. A new signature (another hash) makes them
// stale: a guard's stamp, a verdict, or a deadline the new bytes may not carry.
const ABOUT_THE_BYTES = ['raw', 'deadSeenAt', 'expiredAt', 'refusedAt', 'code', 'blockNumber', 'gasUsed', 'deadline'];

function stepPersist(handle, key, meta = {}) {
  return async (rec) => {
    handle.update((job) => {
      const prev = job.steps[key] || {};
      const next = { ...prev };
      if (prev.hash !== undefined && prev.hash !== rec.hash) for (const k of ABOUT_THE_BYTES) delete next[k];
      Object.assign(next, meta, { status: rec.status, hash: rec.hash, nonce: rec.nonce });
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

const isPending = (s) => Boolean(s && (s.status === 'signed' || s.status === 'sent') && s.raw);

function pendingSteps(job) {
  return Object.entries(job.steps)
    .filter(([, s]) => isPending(s))
    .map(([key, s]) => ({ key, raw: s.raw, hash: s.hash, nonce: s.nonce }));
}

// Skip a mined step; resend one left signed/sent (its raw tx may still land,
// and re-signing would burn a second nonce and pay twice); otherwise send fresh.
// A dry-run step has no raw, so it is simply signed again and nothing is broadcast.
// onPersist(rec), optional, runs after each record is stored. The sender stores 'signed'
// immediately before it takes its scheduler slot, so a caller can order entry by it. A
// throwing listener never breaks the send.
// deadline, for a trade: the on-chain deadline (block time, seconds) the bytes of `tx` carry.
// It is stored with them, so a later check can tell when they can only revert (jobs/pending.js).
async function runStep(ctx, handle, key, { wallet, tx, kind = 'trade', priority = 1, reconcile, onPersist, deadline }) {
  const s = handle.get().steps[key];
  if (s && s.status === 'mined') return { skipped: true, hash: s.hash };
  // Dropped by the pending-send guard: a later job may have replaced it. Terminal
  // for this job; signing again here could pay twice.
  if (s && s.status === 'dropped') return { skipped: true, dropped: true, hash: s.hash };
  const meta = { kind, from: wallet.address };
  if (deadline !== undefined && deadline !== null) meta.deadline = Number(deadline);
  const store = stepPersist(handle, key, meta);
  const persist = onPersist
    ? async (rec) => { await store(rec); try { onPersist(rec); } catch { /* a listener never breaks a send */ } }
    : store;
  try {
    if (s && (s.status === 'signed' || s.status === 'sent') && s.raw) {
      return await ctx.sender.resend({ address: wallet.address, raw: s.raw, hash: s.hash, nonce: s.nonce, kind, priority, persist, reconcile });
    }
    return await ctx.sender.send({ wallet, tx, kind, priority, persist, reconcile });
  } catch (err) {
    // Refused before anything was posted: the signed bytes are dead, so the step
    // must not look pending (it would block the pending-send guard forever).
    if (err && err.name === 'SendError' && err.maybeSent === false && REFUSED.has(err.action)) {
      handle.update((job) => {
        const cur = job.steps[key];
        // The action stands in for a code Montra did not give (exhausted, off), so the step says why.
        if (cur) { cur.status = 'refused'; cur.refusedAt = Date.now(); cur.code = err.code || err.action; }
      });
    }
    throw err;
  }
}

function clearStep(handle, key) { handle.update((job) => { delete job.steps[key]; }); }

const succeeded = (r) => r.status === '0x1' || r.status === 1 || r.status === 1n || r.status === '1';

// The chain's word on a step's recorded hash, recorded on the step: 'mined' (never traded again),
// 'reverted' (its nonce is spent and it can never land), or null when there is no receipt.
async function recordLanded(ctx, handle, key) {
  const s = handle.get().steps[key];
  if (!s || !s.hash) return null;
  const receipt = await ctx.read.call('eth_getTransactionReceipt', [s.hash]);
  if (!receipt) return null;
  const status = succeeded(receipt) ? 'mined' : 'reverted';
  handle.update((j) => {
    const cur = j.steps[key];
    if (cur && cur.hash === s.hash) { cur.status = status; cur.blockNumber = Number(BigInt(receipt.blockNumber ?? 0)); }
  });
  return status;
}

module.exports = { stepPersist, stepDone, pendingSteps, isPending, runStep, clearStep, recordLanded };
