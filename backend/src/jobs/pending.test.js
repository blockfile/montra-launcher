'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertNoPendingSends } = require('./pending');
const { runStep } = require('./steps');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';

function setup({ steps, receipt = null, count = 0, readError = false }) {
  const job = { id: 'old', steps };
  const ctx = {
    read: fakeRpc({
      eth_getTransactionReceipt: () => { if (readError) throw new Error('rpc down'); return receipt; },
      eth_getTransactionCount: () => `0x${count.toString(16)}`,
    }),
    jobs: { list: () => [job], update: (u, id, m) => { m(job); return job; } },
  };
  return { ctx, job };
}
const sent = (over = {}) => ({ status: 'sent', raw: '0xr', hash: '0xh', nonce: 5, kind: 'transfer', from: A, ...over });

test('a pending step that may still land (nonce >= latest, no receipt) blocks with 409', async () => {
  const { ctx, job } = setup({ steps: { 'hype:w1': sent() }, count: 5 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => e.status === 409 && e.message === 'Job old has a transfer from ' + A + ' that may still land or has not been recorded (tx 0xh). Resume that job first.');
  assert.equal(job.steps['hype:w1'].status, 'sent');
});

test('a pending step with a receipt blocks: it landed but was not recorded', async () => {
  const { ctx } = setup({ steps: { x: sent() }, receipt: { blockNumber: '0x1' }, count: 9 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => e.status === 409 && /not been recorded/.test(e.message));
});

test('a provably dead step (no receipt, nonce below latest) is marked dropped and does not block', async () => {
  const { ctx, job } = setup({ steps: { x: sent() }, count: 6 });
  await assertNoPendingSends(ctx, 'u', [A]);
  assert.equal(job.steps.x.status, 'dropped');
  assert.equal(job.steps.x.hash, '0xh');
});

test('a pending step from an unrelated wallet does not block', async () => {
  const { ctx, job } = setup({ steps: { x: sent({ from: B }) }, count: 0 });
  await assertNoPendingSends(ctx, 'u', [A]);
  assert.equal(job.steps.x.status, 'sent');
});

test('a read error fails closed with 409', async () => {
  const { ctx } = setup({ steps: { x: sent() }, readError: true });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => e.status === 409 && /could not verify earlier sends/.test(e.message));
});

test('runStep on a dropped step sends fresh', async () => {
  const calls = [];
  const ctx = { sender: { send: async () => { calls.push('send'); return {}; }, resend: async () => { calls.push('resend'); } } };
  const job = { steps: { d: { status: 'dropped', raw: '0xr', hash: '0xh', nonce: 1 } } };
  await runStep(ctx, { get: () => job, update: (m) => m(job) }, 'd', { wallet: { address: A }, tx: {}, kind: 'transfer' });
  assert.deepEqual(calls, ['send']);
});
