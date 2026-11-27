'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepPersist, stepDone, pendingSteps, runStep, clearStep } = require('./steps');

// Fake handle: update() applies the mutator to an in-memory job.
function fakeHandle() {
  const job = { id: 'j1', steps: {} };
  return {
    job,
    update(mutator) { mutator(job); return job; },
  };
}

test('stepPersist keeps hash, nonce, raw and status', async () => {
  const h = fakeHandle();
  const persist = stepPersist(h, 'a');
  await persist({ status: 'signed', raw: '0x02f8', hash: '0xh1', nonce: 7 });
  assert.deepEqual(h.job.steps.a, { status: 'signed', hash: '0xh1', nonce: 7, raw: '0x02f8' });
});

test('stepPersist reduces a receipt to numeric blockNumber and gasUsed', async () => {
  const h = fakeHandle();
  await stepPersist(h, 'a')({ status: 'mined', raw: '0x02', hash: '0xh', nonce: 1, receipt: { blockNumber: '0x10', gasUsed: 21000n } });
  assert.equal(h.job.steps.a.blockNumber, 16);
  assert.equal(h.job.steps.a.gasUsed, 21000);
  assert.equal(typeof h.job.steps.a.gasUsed, 'number');
});

test('a later record merges over an earlier one for the same key', async () => {
  const h = fakeHandle();
  const persist = stepPersist(h, 'a');
  await persist({ status: 'signed', raw: '0x02', hash: '0xh', nonce: 3 });
  await persist({ status: 'sent', raw: '0x02', hash: '0xh', nonce: 3 });
  assert.equal(h.job.steps.a.status, 'sent');
  assert.equal(h.job.steps.a.raw, '0x02');
  assert.equal(h.job.steps.a.nonce, 3);
});

test('stepPersist copies dryRun and never invents a raw', async () => {
  const h = fakeHandle();
  await stepPersist(h, 'a')({ status: 'signed', hash: '0xh', nonce: 5, dryRun: true });
  assert.equal(h.job.steps.a.dryRun, true);
  assert.equal(h.job.steps.a.status, 'signed');
  assert.equal('raw' in h.job.steps.a, false);
  assert.equal(h.job.steps.a.raw, undefined);
});

test('stepDone is true only for mined', () => {
  assert.equal(stepDone({ steps: { a: { status: 'mined' } } }, 'a'), true);
  assert.equal(stepDone({ steps: { a: { status: 'reverted' } } }, 'a'), false);
  assert.equal(stepDone({ steps: {} }, 'a'), false);
});

test('pendingSteps returns only signed or sent steps that have a raw', () => {
  const job = { steps: {
    s: { status: 'signed', raw: '0x1', hash: '0xs', nonce: 1 },
    t: { status: 'sent', raw: '0x2', hash: '0xt', nonce: 2 },
    m: { status: 'mined', raw: '0x3', hash: '0xm', nonce: 3 },
    r: { status: 'reverted', raw: '0x4', hash: '0xr', nonce: 4 },
    d: { status: 'signed', hash: '0xd', nonce: 5, dryRun: true },
  } };
  const pending = pendingSteps(job);
  assert.deepEqual(pending.map((p) => p.key).sort(), ['s', 't']);
  assert.deepEqual(pending.find((p) => p.key === 't'), { key: 't', raw: '0x2', hash: '0xt', nonce: 2 });
});

test('runStep skips mined, resends pending, sends fresh', async () => {
  const calls = [];
  const ctx = { sender: {
    send: async (o) => { calls.push(['send', o.kind]); await o.persist({ status: 'mined', hash: '0xh', nonce: 1, raw: '0xr', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } }); return { hash: '0xh' }; },
    resend: async (o) => { calls.push(['resend', o.raw]); return { hash: o.hash }; },
  } };
  const job = { steps: { done: { status: 'mined', hash: '0xa' }, half: { status: 'sent', raw: '0xraw', hash: '0xb', nonce: 3 } } };
  const handle = { get: () => job, update: (m) => m(job) };
  const wallet = { address: '0x00000000000000000000000000000000000000a1' };
  assert.deepEqual(await runStep(ctx, handle, 'done', { wallet, tx: {}, kind: 'transfer' }), { skipped: true, hash: '0xa' });
  await runStep(ctx, handle, 'half', { wallet, tx: {}, kind: 'transfer' });
  await runStep(ctx, handle, 'new', { wallet, tx: {}, kind: 'transfer' });
  assert.deepEqual(calls, [['resend', '0xraw'], ['send', 'transfer']]);
  assert.equal(job.steps.new.kind, 'transfer');
  assert.equal(job.steps.new.from, wallet.address);
  assert.ok(job.steps.new.minedAt > 0);
});

test('runStep calls onPersist after each record is stored, for sends and resends', async () => {
  const seen = [];
  const job = { steps: { half: { status: 'sent', raw: '0xraw', hash: '0xb', nonce: 3 } } };
  const handle = { get: () => job, update: (m) => m(job) };
  const ctx = { sender: {
    send: async (o) => {
      await o.persist({ status: 'signed', hash: '0xh', nonce: 1, raw: '0xr' });
      await o.persist({ status: 'mined', hash: '0xh', nonce: 1, raw: '0xr', receipt: { blockNumber: '0x1', gasUsed: '0x1' } });
      return { hash: '0xh' };
    },
    resend: async (o) => { await o.persist({ status: 'mined', hash: o.hash, nonce: o.nonce, raw: o.raw }); return { hash: o.hash }; },
  } };
  const wallet = { address: '0x00000000000000000000000000000000000000a1' };
  // When onPersist runs, the record is already in the job.
  const onPersist = (rec) => seen.push([rec.status, job.steps[rec.hash === '0xb' ? 'half' : 'new'].status]);
  await runStep(ctx, handle, 'new', { wallet, tx: {}, onPersist });
  await runStep(ctx, handle, 'half', { wallet, tx: {}, onPersist });
  assert.deepEqual(seen, [['signed', 'signed'], ['mined', 'mined'], ['mined', 'mined']]);
  // A listener that throws never breaks the send.
  await runStep(ctx, handle, 'other', { wallet, tx: {}, onPersist: () => { throw new Error('listener'); } });
  assert.equal(job.steps.other.status, 'mined');
});

test('a dry-run step (no raw) is sent fresh, never resent', async () => {
  const calls = [];
  const ctx = { sender: { send: async () => { calls.push('send'); return {}; }, resend: async () => { calls.push('resend'); } } };
  const job = { steps: { d: { status: 'signed', hash: '0xd', nonce: 1, dryRun: true } } };
  await runStep(ctx, { get: () => job, update: (m) => m(job) }, 'd', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' });
  assert.deepEqual(calls, ['send']);
});

test('minedAt is set once and not moved by a later record', async () => {
  const h = fakeHandle();
  await stepPersist(h, 'a')({ status: 'mined', hash: '0x1', nonce: 1 });
  const first = h.job.steps.a.minedAt;
  h.job.steps.a.minedAt = 5;
  await stepPersist(h, 'a')({ status: 'mined', hash: '0x1', nonce: 1 });
  assert.equal(first > 5, true);
  assert.equal(h.job.steps.a.minedAt, 5);
});

test('clearStep removes a step', () => {
  const job = { steps: { a: { status: 'signed' } } };
  clearStep({ update: (m) => m(job) }, 'a');
  assert.equal(job.steps.a, undefined);
});

test('runStep on a dropped step signs nothing and reports dropped', async () => {
  const calls = [];
  const ctx = { sender: { send: async () => { calls.push('send'); return {}; }, resend: async () => { calls.push('resend'); } } };
  const job = { steps: { d: { status: 'dropped', raw: '0xr', hash: '0xh', nonce: 1 } } };
  const out = await runStep(ctx, { get: () => job, update: (m) => m(job) }, 'd', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' });
  assert.deepEqual(out, { skipped: true, dropped: true, hash: '0xh' });
  assert.deepEqual(calls, []);
});

const sendErr = (over) => Object.assign(new Error('refused'), { name: 'SendError', ...over });

test('a never-posted refusal marks the step refused, keeps hash and nonce, and rethrows', async () => {
  const ctx = { sender: { send: async (o) => { await o.persist({ status: 'signed', raw: '0xr', hash: '0xh', nonce: 3 }); throw sendErr({ action: 'permanent', code: 'gas-low', maybeSent: false }); } } };
  const job = { steps: {} };
  const handle = { get: () => job, update: (m) => m(job) };
  await assert.rejects(runStep(ctx, handle, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }), /refused/);
  assert.equal(job.steps.k.status, 'refused');
  assert.equal(job.steps.k.hash, '0xh');
  assert.equal(job.steps.k.nonce, 3);
  assert.equal(job.steps.k.code, 'gas-low');
  assert.ok(job.steps.k.refusedAt > 0);
});

test('a refusal of a resend (maybeSent true) leaves the step pending', async () => {
  const ctx = { sender: { resend: async () => { throw sendErr({ action: 'revert', code: 'revert', maybeSent: true }); } } };
  const job = { steps: { k: { status: 'sent', raw: '0xr', hash: '0xh', nonce: 3 } } };
  await assert.rejects(runStep(ctx, { get: () => job, update: (m) => m(job) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }));
  assert.equal(job.steps.k.status, 'sent');
});

test('runStep on a refused step sends fresh', async () => {
  const calls = [];
  const ctx = { sender: { send: async () => { calls.push('send'); return {}; }, resend: async () => { calls.push('resend'); } } };
  const job = { steps: { k: { status: 'refused', raw: '0xr', hash: '0xh', nonce: 3 } } };
  await runStep(ctx, { get: () => job, update: (m) => m(job) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' });
  assert.deepEqual(calls, ['send']);
});

// Docs 2218: but for not-posted, a refused send sent nothing. A send that gave up after
// repeated wait refusals (exhausted), a nonce-pending answer to bytes never posted, and a
// bare -32003 (sending switched off) all mean these bytes never left: refused, not pending.
test('exhausted, never-resend and off failures with maybeSent false mark the step refused', async () => {
  for (const action of ['exhausted', 'never-resend', 'off']) {
    const ctx = { sender: { send: async (o) => { await o.persist({ status: 'signed', raw: '0xr', hash: '0xh', nonce: 3 }); throw sendErr({ action, code: action, maybeSent: false }); } } };
    const job = { steps: {} };
    await assert.rejects(runStep(ctx, { get: () => job, update: (m) => m(job) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }));
    assert.equal(job.steps.k.status, 'refused', action);
    assert.equal(job.steps.k.hash, '0xh', action);
    assert.equal(job.steps.k.code, action);
  }
});

test('an unknown failure leaves the step pending, never refused, even with maybeSent false', async () => {
  const ctx = { sender: { send: async (o) => { await o.persist({ status: 'signed', raw: '0xr', hash: '0xh', nonce: 3 }); throw sendErr({ action: 'unknown', maybeSent: false }); } } };
  const job = { steps: {} };
  await assert.rejects(runStep(ctx, { get: () => job, update: (m) => m(job) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }));
  assert.equal(job.steps.k.status, 'signed');
  assert.ok(job.steps.k.raw);
});

test('nothing is ever marked refused when maybeSent is true, whatever the action', async () => {
  for (const action of ['exhausted', 'never-resend', 'off', 'permanent', 'revert', 'funds', 'barred', 'unknown']) {
    const ctx = { sender: {
      send: async (o) => { await o.persist({ status: 'signed', raw: '0xr', hash: '0xh', nonce: 3 }); throw sendErr({ action, maybeSent: true }); },
      resend: async () => { throw sendErr({ action, maybeSent: true }); },
    } };
    const fresh = { steps: {} };
    await assert.rejects(runStep(ctx, { get: () => fresh, update: (m) => m(fresh) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }));
    assert.equal(fresh.steps.k.status, 'signed', action);
    const resent = { steps: { k: { status: 'sent', raw: '0xr', hash: '0xh', nonce: 3 } } };
    await assert.rejects(runStep(ctx, { get: () => resent, update: (m) => m(resent) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }));
    assert.equal(resent.steps.k.status, 'sent', action);
  }
});

test('an unknown failure from the real sender path leaves the step pending (maybeSent true)', async () => {
  const ctx = { sender: { send: async (o) => { await o.persist({ status: 'signed', raw: '0xr', hash: '0xh', nonce: 3 }); throw sendErr({ action: 'unknown', maybeSent: true }); } } };
  const job = { steps: {} };
  await assert.rejects(runStep(ctx, { get: () => job, update: (m) => m(job) }, 'k', { wallet: { address: '0xa' }, tx: {}, kind: 'transfer' }));
  assert.equal(job.steps.k.status, 'signed');
});

test('I2: a deadline given to runStep is stored with the signed record, and kept through a resend', async () => {
  const job = { steps: {} };
  const handle = { get: () => job, update: (m) => m(job) };
  const ctx = { sender: {
    send: async (o) => { await o.persist({ status: 'signed', raw: '0xr', hash: '0xh', nonce: 3 }); throw sendErr({ action: 'unconfirmed', maybeSent: true }); },
    resend: async (o) => { await o.persist({ status: 'mined', hash: o.hash, nonce: o.nonce, raw: o.raw }); return {}; },
  } };
  await assert.rejects(runStep(ctx, handle, 'sell:w1', { wallet: { address: '0xa' }, tx: {}, kind: 'trade', deadline: 1234 }));
  assert.equal(job.steps['sell:w1'].deadline, 1234);
  await runStep(ctx, handle, 'sell:w1', { wallet: { address: '0xa' }, tx: {}, kind: 'trade' });
  assert.equal(job.steps['sell:w1'].status, 'mined');
  assert.equal(job.steps['sell:w1'].deadline, 1234);
});

test('I2: a new signature drops what was recorded about the old bytes (stamps, verdicts, the old deadline)', async () => {
  const h = fakeHandle();
  h.job.steps.a = { status: 'expired', raw: '0xold', hash: '0xold', nonce: 3, deadSeenAt: 5, expiredAt: 6, refusedAt: 7, code: 'x', blockNumber: 9, gasUsed: 1, deadline: 100, amountIn: '50' };
  await stepPersist(h, 'a', { kind: 'trade', deadline: 200 })({ status: 'signed', raw: '0xnew', hash: '0xnew', nonce: 3 });
  assert.deepEqual(h.job.steps.a, { status: 'signed', raw: '0xnew', hash: '0xnew', nonce: 3, kind: 'trade', deadline: 200, amountIn: '50' });
  // No deadline given for the new bytes: the old one is not carried over to them.
  h.job.steps.b = { status: 'refused', raw: '0xold', hash: '0xold', nonce: 1, deadline: 100 };
  await stepPersist(h, 'b', { kind: 'trade' })({ status: 'signed', raw: '0xnew', hash: '0xnew', nonce: 1 });
  assert.equal(h.job.steps.b.deadline, undefined);
  // The same bytes again (sent, mined): nothing is dropped.
  await stepPersist(h, 'a', { kind: 'trade' })({ status: 'sent', raw: '0xnew', hash: '0xnew', nonce: 3 });
  assert.equal(h.job.steps.a.deadline, 200);
});
