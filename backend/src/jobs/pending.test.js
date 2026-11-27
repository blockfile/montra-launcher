'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertNoPendingSends, DROP_CONFIRM_MS } = require('./pending');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';

// An array is consumed one per call (the last repeats); anything else is a constant.
const seq = (v) => { let i = 0; return () => { const x = Array.isArray(v) ? v[Math.min(i, v.length - 1)] : v; i += 1; return x; }; };

function setup({ steps, receipt = null, tx = null, count = 0, readError = false, t = { now: 1000 } }) {
  const job = { id: 'old', steps };
  const rc = seq(receipt);
  const ct = seq(count);
  const ctx = {
    now: () => t.now,
    read: fakeRpc({
      eth_getTransactionCount: () => `0x${ct().toString(16)}`,
      eth_getTransactionReceipt: () => { if (readError) throw new Error('rpc down'); return rc(); },
      eth_getTransactionByHash: seq(tx),
    }),
    jobs: { list: () => [job], update: (u, id, m) => { m(job); return job; } },
  };
  return { ctx, job, t };
}
const sent = (over = {}) => ({ status: 'sent', raw: '0xr', hash: '0xh', nonce: 5, kind: 'transfer', from: A, ...over });
const blocked = (e) => e.status === 409;

test('a pending step that may still land (nonce >= latest, no receipt) blocks with 409', async () => {
  const { ctx, job } = setup({ steps: { 'hype:w1': sent() }, count: 5 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => e.status === 409 && e.message === `Job old has a transfer from ${A} that may still land or has not been recorded (tx 0xh). Resume that job first.`);
  assert.equal(job.steps['hype:w1'].status, 'sent');
});

test('a pending step with a receipt blocks: it landed but was not recorded', async () => {
  const { ctx, job } = setup({ steps: { x: sent() }, receipt: { blockNumber: '0x1' }, count: 9 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => blocked(e) && /not been recorded/.test(e.message));
  assert.equal(job.steps.x.status, 'sent');
});

test('a transaction known by hash (in the inbox or mempool) blocks even with no receipt', async () => {
  const { ctx } = setup({ steps: { x: sent() }, tx: { hash: '0xh' }, count: 9 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), blocked);
});

test('first dead verdict stamps deadSeenAt and blocks without dropping', async () => {
  const { ctx, job } = setup({ steps: { x: sent() }, count: 6 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => blocked(e) && e.message === 'Checking an earlier send (tx 0xh); try again in 15 s.');
  assert.equal(job.steps.x.status, 'sent');
  assert.equal(job.steps.x.deadSeenAt, 1000);
});

test('dead twice, 15 s apart: dropped on the second call only (hash kept)', async () => {
  const { ctx, job, t } = setup({ steps: { x: sent() }, count: 6 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), blocked);
  t.now += DROP_CONFIRM_MS - 1;
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), blocked);
  assert.equal(job.steps.x.status, 'sent');
  t.now += 1;
  await assertNoPendingSends(ctx, 'u', [A]);
  assert.equal(job.steps.x.status, 'dropped');
  assert.equal(job.steps.x.hash, '0xh');
});

test('a lagging node: receipt null the first time, present the second: never dropped, 409 both times, stamp cleared', async () => {
  const { ctx, job, t } = setup({ steps: { x: sent() }, count: 6, receipt: [null, { blockNumber: '0x1' }] });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), blocked);
  assert.equal(job.steps.x.deadSeenAt, 1000);
  t.now += 60_000;
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => blocked(e) && /not been recorded/.test(e.message));
  assert.equal(job.steps.x.status, 'sent');
  assert.equal(job.steps.x.deadSeenAt, undefined);
});

test('the transfer lands between the count read and the receipt read: not dropped', async () => {
  // The count (read first) still says nonce 5; the receipt now exists.
  const { ctx, job } = setup({ steps: { x: sent() }, count: 5, receipt: { blockNumber: '0x2' } });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), blocked);
  assert.equal(job.steps.x.status, 'sent');
});

test('a pending step from an unrelated wallet does not block', async () => {
  const { ctx, job } = setup({ steps: { x: sent({ from: B }) }, count: 0 });
  await assertNoPendingSends(ctx, 'u', [A]);
  assert.equal(job.steps.x.status, 'sent');
});

test('a refused step is not pending and does not block', async () => {
  const { ctx } = setup({ steps: { x: sent({ status: 'refused' }) }, count: 0 });
  await assertNoPendingSends(ctx, 'u', [A]);
});

test('a read error fails closed with 409', async () => {
  const { ctx } = setup({ steps: { x: sent() }, readError: true });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => blocked(e) && /could not verify earlier sends/.test(e.message));
});
