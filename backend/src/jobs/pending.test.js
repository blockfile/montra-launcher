'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertNoPendingSends, DROP_CONFIRM_MS } = require('./pending');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';

// An array is consumed one per call (the last repeats); anything else is a constant.
const seq = (v) => { let i = 0; return () => { const x = Array.isArray(v) ? v[Math.min(i, v.length - 1)] : v; i += 1; return x; }; };

// pinnedError: a count pinned to a block number fails (the node lacks that block); 'latest' still answers.
function setup({ steps, receipt = null, tx = null, count = 0, readError = false, pinnedError = false, t = { now: 1000 }, blockTime = 1_000_000 }) {
  const job = { id: 'old', steps };
  const rc = seq(receipt);
  const ct = seq(count);
  const bt = seq(blockTime);
  const ctx = {
    now: () => t.now,
    read: fakeRpc({
      eth_getTransactionCount: ([, tag]) => {
        if (pinnedError && /^0x/.test(tag)) throw new Error('header not found');
        return `0x${ct().toString(16)}`;
      },
      eth_getTransactionReceipt: () => { if (readError) throw new Error('rpc down'); return rc(); },
      eth_getTransactionByHash: seq(tx),
      eth_getBlockByNumber: () => ({ number: '0x10', timestamp: `0x${bt().toString(16)}`, baseFeePerGas: '0x5' }),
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
  await assert.rejects(assertNoPendingSends(ctx, 'u', [A]), (e) => blocked(e) && e.message === 'Checking an earlier send of job old (tx 0xh); try again in 15 s.');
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

// ---- I2: a trade whose deadline has passed with no receipt can only revert (docs 1507).
const { Wallet, keccak256 } = require('ethers');
const T = require('../montra/trade');
const { HYPE } = require('../montra/abi');

const TRADER = new Wallet(`0x${'22'.repeat(32)}`);
const ROUTER_ADDR = '0x0000000000000000000000000000000000000f03';
const KEY = { currency0: HYPE, currency1: '0x00000000000000000000000000000000000000a1', fee: 0x800000, tickSpacing: 200, hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' };
const D = 1_000_000; // the deadline the trade's bytes carry

async function tradeStep(over = {}, { deadline = D, nonce = 5 } = {}) {
  const tx = T.buildSell({ router: ROUTER_ADDR, key: KEY, quoteIsCurrency0: true, amountIn: 10n, minOut: 9n, recipient: TRADER.address, deadline });
  const raw = await TRADER.signTransaction({ type: 2, chainId: 99901, nonce, to: tx.to, data: tx.data, value: 0n, gasLimit: 350_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n });
  return { status: 'sent', raw, hash: keccak256(raw), nonce, kind: 'trade', from: TRADER.address, deadline, ...over };
}

test('I2: a trade past its deadline, its nonce unused at that block and no receipt, is retired on a second check 15 s later, then stops blocking', async () => {
  const step = await tradeStep();
  // The nonce rule alone would block for ever: the count never passes the stuck nonce.
  const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 5, blockTime: D + 1 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), (e) => blocked(e) && e.message === `Checking an earlier send of job old (tx ${step.hash}); try again in 15 s.`);
  assert.equal(job.steps['sell:w1'].status, 'sent');
  t.now += DROP_CONFIRM_MS - 1;
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
  t.now += 1;
  await assertNoPendingSends(ctx, 'u', [TRADER.address]);
  // Dropped, not expired: retired on behalf of a new job, which may be the replacement trade, so
  // its own job never re-quotes it (terminal, as for a transfer).
  assert.equal(job.steps['sell:w1'].status, 'dropped');
  assert.equal(job.steps['sell:w1'].hash, step.hash);
});

test('I2: a trade at or before its deadline still blocks, and the answer says when it expires', async () => {
  const step = await tradeStep();
  const { ctx, job } = setup({ steps: { 'sell:w1': step }, count: 5, blockTime: D });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), (e) => blocked(e) && e.message.startsWith(`Job old has a trade from ${TRADER.address} that may still land`) && e.message.includes(`${D}`));
  assert.equal(job.steps['sell:w1'].status, 'sent');
  assert.equal(job.steps['sell:w1'].deadSeenAt, undefined);
});

test('I2: a trade past its deadline with a receipt, or known by hash, is never expired', async () => {
  for (const extra of [{ receipt: { status: '0x1', blockNumber: '0x1' } }, { tx: { hash: '0xh' } }]) {
    const step = await tradeStep();
    const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 5, blockTime: D + 100, ...extra });
    await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
    t.now += 60_000;
    await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
    assert.equal(job.steps['sell:w1'].status, 'sent');
  }
});

test('I2: the deadline must be the one the signed bytes carry, for a trade step whose hash is those bytes', async () => {
  // A recorded deadline earlier than the bytes', a hash that is not the bytes', and a step that is not a trade.
  const cases = [
    await tradeStep({ deadline: D - 500 }, { deadline: D }),
    await tradeStep({ hash: `0x${'ab'.repeat(32)}` }),
    await tradeStep({ kind: 'transfer' }),
    await tradeStep({ deadline: undefined }),
  ];
  for (const step of cases) {
    const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 5, blockTime: D - 100 });
    await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
    t.now += 60_000;
    await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
    assert.equal(job.steps['sell:w1'].status, 'sent', JSON.stringify({ kind: step.kind, deadline: step.deadline }));
    assert.equal(job.steps['sell:w1'].deadSeenAt, undefined);
  }
});

test('the guard reads the latest block first, then each count pinned to that block, then the receipt and the tx by hash', async () => {
  const step = await tradeStep();
  const { ctx } = setup({ steps: { x: sent({ from: TRADER.address, nonce: 9 }), 'sell:w1': step }, count: 5, blockTime: D + 1 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
  assert.deepEqual(ctx.read.calls.map((c) => c.method), [
    'eth_getBlockByNumber',
    'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_getTransactionByHash',
    'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_getTransactionByHash',
  ]);
  assert.deepEqual(ctx.read.calls[0].params, ['latest', false]);
  // Pinned to the block read first ('0x10' in setup), never 'latest'.
  for (const c of ctx.read.calls.filter((x) => x.method === 'eth_getTransactionCount')) assert.deepEqual(c.params, [TRADER.address, '0x10']);
});

test('a trade past its deadline whose pinned count cannot be read is never retired: 409, nothing stamped', async () => {
  const step = await tradeStep();
  const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 5, blockTime: D + 100, pinnedError: true });
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), (e) => blocked(e) && /could not verify earlier sends/.test(e.message));
    t.now += DROP_CONFIRM_MS;
  }
  assert.equal(job.steps['sell:w1'].status, 'sent');
  assert.equal(job.steps['sell:w1'].deadSeenAt, undefined);
});

test('a trade past its deadline whose nonce was used by that block, and whose receipt shows, is never retired', async () => {
  const step = await tradeStep();
  const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 6, blockTime: D + 100, receipt: [null, { status: '0x1', blockNumber: '0x1' }] });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
  t.now += DROP_CONFIRM_MS;
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), (e) => blocked(e) && /not been recorded/.test(e.message));
  assert.equal(job.steps['sell:w1'].status, 'sent');
  assert.equal(job.steps['sell:w1'].deadSeenAt, undefined);
});

test('a trade whose recorded nonce or sender is not the one its bytes carry is never dead by its deadline', async () => {
  const other = new Wallet(`0x${'33'.repeat(32)}`).address;
  // The bytes are at nonce 5 from TRADER. A record at nonce 6, or from another account.
  const cases = [await tradeStep({ nonce: 6 }), await tradeStep({ from: other })];
  for (const step of cases) {
    const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 5, blockTime: D + 100 });
    await assert.rejects(assertNoPendingSends(ctx, 'u', [step.from]), blocked);
    t.now += 60_000;
    await assert.rejects(assertNoPendingSends(ctx, 'u', [step.from]), blocked);
    assert.equal(job.steps['sell:w1'].status, 'sent', JSON.stringify({ nonce: step.nonce, from: step.from }));
    assert.equal(job.steps['sell:w1'].deadSeenAt, undefined);
  }
});

test('I2: a replaced nonce on a trade is still dropped (terminal), not expired', async () => {
  const step = await tradeStep();
  const { ctx, job, t } = setup({ steps: { 'sell:w1': step }, count: 6, blockTime: D + 1 });
  await assert.rejects(assertNoPendingSends(ctx, 'u', [TRADER.address]), blocked);
  t.now += DROP_CONFIRM_MS;
  await assertNoPendingSends(ctx, 'u', [TRADER.address]);
  assert.equal(job.steps['sell:w1'].status, 'dropped');
});

// ---- expiredOnResend: Montra's Expired answer to a resend is dead only if the latest block is past
// the deadline and the nonce was unused there.
const { expiredOnResend } = require('./pending');
const { SendError } = require('../send/sender');

function resendSetup({ step, count = 5, receipt = null, tx = null, pinnedError = false, blockTime = D + 50 }) {
  const job = { id: 'j', steps: { 'sell:w1': step } };
  const handle = { get: () => job, update: (m) => { m(job); return job; } };
  const ctx = {
    now: () => 1234,
    read: fakeRpc({
      eth_getBlockByNumber: () => ({ number: '0x10', timestamp: `0x${blockTime.toString(16)}`, baseFeePerGas: '0x5' }),
      eth_getTransactionCount: ([, tag]) => { if (pinnedError && /^0x/.test(tag)) throw new Error('header not found'); return `0x${count.toString(16)}`; },
      eth_getTransactionReceipt: () => receipt,
      eth_getTransactionByHash: () => tx,
    }),
  };
  return { ctx, handle, job };
}
const expiredErr = () => new SendError('refused: Expired', { action: 'revert', code: 'revert', revert: { name: 'Expired' }, maybeSent: true });

test('expiredOnResend: an Expired answer with the pinned count above the nonce is not dead; the step is left as it was', async () => {
  const step = await tradeStep();
  const { ctx, handle, job } = resendSetup({ step, count: 6 });
  assert.equal(await expiredOnResend(ctx, handle, 'sell:w1', step, expiredErr()), false);
  assert.equal(job.steps['sell:w1'].status, 'sent');
});

test('expiredOnResend: dead only with the nonce unused at the latest block (read first), no receipt and no tx by hash', async () => {
  const step = await tradeStep();
  const { ctx, handle, job } = resendSetup({ step, count: 5 });
  assert.equal(await expiredOnResend(ctx, handle, 'sell:w1', step, expiredErr()), true);
  assert.equal(job.steps['sell:w1'].status, 'expired');
  assert.deepEqual(ctx.read.calls.map((c) => c.method), ['eth_getBlockByNumber', 'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_getTransactionByHash']);
  assert.deepEqual(ctx.read.calls[1].params, [TRADER.address, '0x10']);
  for (const extra of [{ receipt: { status: '0x1', blockNumber: '0x1' } }, { tx: { hash: step.hash } }]) {
    const s = resendSetup({ step: await tradeStep(), count: 5, ...extra });
    assert.equal(await expiredOnResend(s.ctx, s.handle, 'sell:w1', s.job.steps['sell:w1'], expiredErr()), false);
    assert.equal(s.job.steps['sell:w1'].status, 'sent');
  }
});

test('expiredOnResend: a pinned count that cannot be read is not dead (fail closed)', async () => {
  const step = await tradeStep();
  const { ctx, handle, job } = resendSetup({ step, count: 5, pinnedError: true });
  assert.equal(await expiredOnResend(ctx, handle, 'sell:w1', step, expiredErr()), false);
  assert.equal(job.steps['sell:w1'].status, 'sent');
});

test('expiredOnResend: a latest block at or before the deadline is not dead, even with the nonce unused there', async () => {
  // The block may predate the one the trade landed in, so a count pinned to it proves nothing.
  for (const blockTime of [D, D - 50]) {
    const step = await tradeStep();
    const { ctx, handle, job } = resendSetup({ step, count: 5, blockTime });
    assert.equal(await expiredOnResend(ctx, handle, 'sell:w1', step, expiredErr()), false, `block time ${blockTime}`);
    assert.equal(job.steps['sell:w1'].status, 'sent');
  }
});

test('expiredOnResend: a step whose bytes carry no readable deadline is not dead', async () => {
  const cases = [
    await tradeStep({ deadline: D - 500 }, { deadline: D }),
    await tradeStep({ hash: `0x${'ab'.repeat(32)}` }),
    await tradeStep({ kind: 'transfer' }),
    await tradeStep({ nonce: 6 }),
    { ...sent({ kind: 'trade', from: TRADER.address, deadline: D }) }, // placeholder bytes
  ];
  for (const step of cases) {
    const { ctx, handle, job } = resendSetup({ step, count: 5, blockTime: D + 100 });
    assert.equal(await expiredOnResend(ctx, handle, 'sell:w1', step, expiredErr()), false, JSON.stringify({ kind: step.kind, nonce: step.nonce }));
    assert.equal(job.steps['sell:w1'].status, 'sent');
  }
});
