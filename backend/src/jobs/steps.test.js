'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepPersist, stepDone, pendingSteps } = require('./steps');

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
