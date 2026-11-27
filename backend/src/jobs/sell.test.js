'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, MaxUint256, getAddress } = require('ethers');
const T = require('../montra/trade');
const { runSell } = require('./sell');
const { ERC20, ROUTER, HYPE } = require('../montra/abi');
const { SendError } = require('../send/sender');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const TOKEN = '0x00000000000000000000000000000000000000a1';
const ROUTER_ADDR = '0x0000000000000000000000000000000000000f03';
const LENS_ADDR = '0x0000000000000000000000000000000000000f02';
const KEY = { currency0: HYPE, currency1: TOKEN, fee: 0x800000, tickSpacing: 200, hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' };
const keys = { dev: new Wallet(`0x${'11'.repeat(32)}`), w1: new Wallet(`0x${'22'.repeat(32)}`), w2: new Wallet(`0x${'33'.repeat(32)}`) };
const DEV = keys.dev.address;
const W1 = keys.w1.address;
const W2 = keys.w2.address;

const realView = T.tokenView;
test.before(() => { T.tokenView = async () => ({ key: KEY, quoteIsCurrency0: true, quote: HYPE }); });
test.after(() => { T.tokenView = realView; });

// opts: { walletIds, pct, recipient, slippageBps, bal, allowance, quote, failures, receipt, steps, timestamp }
function setup(opts = {}) {
  const { walletIds = ['w1'], pct = 100, recipient = 'dev', slippageBps = 100, bal = {}, allowance = {}, quote = 1000n, failures = {}, receipt = null, steps = {}, timestamp = 5000 } = opts;
  const sends = [];
  const balances = { [W1]: 1000n, [W2]: 400n, ...bal };
  const job = { id: 'j', data: { token: TOKEN, walletIds, pct, recipient, slippageBps }, steps };
  const stop = { v: false };
  const handle = { get: () => job, update: (m) => m(job), shouldStop: () => stop.v, log() {} };
  const read = fakeRpc({
    eth_getBlockByNumber: () => ({ number: '0x10', timestamp: `0x${timestamp.toString(16)}`, baseFeePerGas: '0x5' }),
    eth_getTransactionReceipt: () => receipt,
    eth_call: ethCallHandler({
      [TOKEN]: { iface: ERC20, fns: {
        balanceOf: ([a]) => [balances[a] || 0n],
        allowance: ([a]) => [allowance[a] !== undefined ? allowance[a] : 0n],
      } },
      [ROUTER_ADDR]: { iface: ROUTER, fns: { quoteExactIn: () => ROUTER.getFunction('quoteExactIn').outputs.map((o, i) => (i === 0 ? quote : o.baseType === 'bool' ? false : 0n)) } },
    }),
  });
  const ctx = {
    read,
    montra: { addresses: async () => ({ router: ROUTER_ADDR, lens: LENS_ADDR }) },
    sender: {
      send: async (o) => {
        const id = Object.keys(keys).find((k) => keys[k].address === o.wallet.address);
        const fail = o.kind === 'trade' && failures[id] && failures[id].shift();
        sends.push({ from: o.wallet.address, tx: o.tx, kind: o.kind });
        if (fail) {
          await o.persist({ status: 'signed', hash: `0xh${sends.length}`, nonce: sends.length, raw: '0xraw' });
          throw fail;
        }
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xraw', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async (o) => { sends.push({ from: o.address, resent: true }); return { hash: o.hash }; },
    },
  };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV }), signer: (id) => keys[id] };
  return { ctx, sends, handle, keystore, job, balances, stop };
}
const decode = (s) => ROUTER.parseTransaction({ data: s.tx.data }).args[0];
const sellsOf = (sends) => sends.filter((s) => s.kind === 'trade');
const refuse = (name, extra = {}) => new SendError('refused', { action: 'revert', revert: { name }, maybeSent: false, ...extra });

test('pct 100 sells exactly balanceOf, zeroForOne = !quoteIsCurrency0, value 0, gas cap, to the dev wallet', async () => {
  const { ctx, sends, handle, keystore } = setup({ allowance: { [W1]: MaxUint256 } });
  await runSell(ctx, handle, { keystore });
  const [s] = sellsOf(sends);
  const p = decode(s);
  assert.equal(p.amountIn, 1000n);
  assert.equal(p.zeroForOne, false);
  assert.equal(p.recipient, DEV);
  assert.equal(s.tx.value, 0n);
  assert.equal(s.tx.gasLimit, T.GAS.swapCap);
  assert.equal(s.tx.to, ROUTER_ADDR);
});

test('pct 25 sells floor(balance * 25 / 100)', async () => {
  const { ctx, sends, handle, keystore } = setup({ pct: 25, bal: { [W1]: 1001n }, allowance: { [W1]: MaxUint256 } });
  await runSell(ctx, handle, { keystore });
  assert.equal(decode(sellsOf(sends)[0]).amountIn, 250n);
});

test('recipient self pays the wallet itself', async () => {
  const { ctx, sends, handle, keystore } = setup({ recipient: 'self', allowance: { [W1]: MaxUint256 } });
  await runSell(ctx, handle, { keystore });
  assert.equal(decode(sellsOf(sends)[0]).recipient, W1);
});

test('enough allowance -> no approval; short allowance -> approve(router, MaxUint256) first as an approval', async () => {
  const a = setup({ allowance: { [W1]: 1000n } });
  await runSell(a.ctx, a.handle, { keystore: a.keystore });
  assert.deepEqual(a.sends.map((s) => s.kind), ['trade']);
  const b = setup({ allowance: { [W1]: 999n } });
  await runSell(b.ctx, b.handle, { keystore: b.keystore });
  assert.deepEqual(b.sends.map((s) => s.kind), ['approval', 'trade']);
  const ap = ERC20.parseTransaction({ data: b.sends[0].tx.data });
  assert.equal(ap.name, 'approve');
  assert.equal(ap.args[0], getAddress(ROUTER_ADDR));
  assert.equal(ap.args[1], MaxUint256);
  assert.equal(b.sends[0].tx.to, TOKEN);
  assert.equal(b.sends[0].tx.gasLimit, T.GAS.approve);
});

test('zero balance -> wallet skipped, nothing sent', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ walletIds: ['w1', 'w2'], bal: { [W1]: 0n }, allowance: { [W2]: MaxUint256 } });
  await runSell(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.from), [W2]);
  assert.deepEqual(job.data.result.map((r) => [r.walletId, r.status]), [['w1', 'skipped'], ['w2', 'mined']]);
});

test('deadline = latest block timestamp + 20; minOut = quote * (10000 - slippageBps) / 10000', async () => {
  const { ctx, sends, handle, keystore } = setup({ quote: 12345n, slippageBps: 250, timestamp: 7000, allowance: { [W1]: MaxUint256 } });
  await runSell(ctx, handle, { keystore });
  const p = decode(sellsOf(sends)[0]);
  assert.equal(p.deadline, 7020n);
  assert.equal(p.minAmountOut, (12345n * 9750n) / 10000n);
});

test('a zero minimum output is refused: nothing is signed', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ quote: 0n, allowance: { [W1]: MaxUint256 } });
  await assert.rejects(() => runSell(ctx, handle, { keystore }), /1 of 1 sells failed/);
  assert.equal(sends.length, 0);
  assert.equal(job.data.result[0].status, 'failed');
});

test('TooLittleReceived once -> re-quoted and re-sent; twice -> that wallet failed, others continue', async () => {
  const once = setup({ allowance: { [W1]: MaxUint256 }, failures: { w1: [refuse('TooLittleReceived')] } });
  await runSell(once.ctx, once.handle, { keystore: once.keystore });
  assert.equal(sellsOf(once.sends).length, 2);
  assert.equal(once.job.data.result[0].status, 'mined');

  const twice = setup({ walletIds: ['w1', 'w2'], allowance: { [W1]: MaxUint256, [W2]: MaxUint256 }, failures: { w1: [refuse('TooLittleReceived'), refuse('TooLittleReceived')] } });
  await assert.rejects(() => runSell(twice.ctx, twice.handle, { keystore: twice.keystore }), /1 of 2 sells failed/);
  assert.equal(sellsOf(twice.sends).filter((s) => s.from === W1).length, 2);
  assert.equal(sellsOf(twice.sends).filter((s) => s.from === W2).length, 1);
  assert.deepEqual(twice.job.data.result.map((r) => r.status), ['failed', 'mined']);
});

test('no retry when maybeSent is not false, when the hash has a receipt, or when the balance no longer covers the amount', async () => {
  const sent = setup({ allowance: { [W1]: MaxUint256 }, failures: { w1: [refuse('TooLittleReceived', { maybeSent: true })] } });
  await assert.rejects(() => runSell(sent.ctx, sent.handle, { keystore: sent.keystore }));
  assert.equal(sellsOf(sent.sends).length, 1);

  const unk = setup({ allowance: { [W1]: MaxUint256 }, failures: { w1: [new SendError('x', { action: 'resend', revert: { name: 'Expired' }, maybeSent: true })] } });
  await assert.rejects(() => runSell(unk.ctx, unk.handle, { keystore: unk.keystore }));
  assert.equal(sellsOf(unk.sends).length, 1);

  const landed = setup({ allowance: { [W1]: MaxUint256 }, receipt: { status: '0x1', blockNumber: '0x1' }, failures: { w1: [refuse('Expired')] } });
  await runSell(landed.ctx, landed.handle, { keystore: landed.keystore });
  assert.equal(sellsOf(landed.sends).length, 1);
  assert.equal(landed.job.steps['sell:w1'].status, 'mined');

  const spent = setup({ allowance: { [W1]: MaxUint256 }, failures: { w1: [refuse('Expired')] } });
  const orig = spent.ctx.sender.send;
  spent.ctx.sender.send = async (o) => { try { return await orig(o); } finally { spent.balances[W1] = 0n; } };
  await assert.rejects(() => runSell(spent.ctx, spent.handle, { keystore: spent.keystore }));
  assert.equal(sellsOf(spent.sends).length, 1);
});

test('a resume never sells a second percentage: a mined sell is skipped, even though the balance fell', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ pct: 50, bal: { [W1]: 500n }, allowance: { [W1]: MaxUint256 },
    steps: { 'sell:w1': { status: 'mined', hash: '0x9', amountIn: '500', kind: 'trade' } } });
  await runSell(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
  assert.equal(job.data.result[0].status, 'mined');
});

test('a resume resends signed bytes (never re-signs), even when the balance already reads zero', async () => {
  const { ctx, sends, handle, keystore } = setup({ bal: { [W1]: 0n }, allowance: { [W1]: MaxUint256 },
    steps: { 'sell:w1': { status: 'signed', hash: '0x9', nonce: 3, raw: '0xraw', amountIn: '500', kind: 'trade' } } });
  await runSell(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => [s.from, s.resent]), [[W1, true]]);
});

test('a resume reuses the recorded amount for a refused step instead of recomputing the percentage', async () => {
  const { ctx, sends, handle, keystore } = setup({ pct: 50, bal: { [W1]: 800n }, allowance: { [W1]: MaxUint256 },
    steps: { 'sell:w1': { status: 'refused', hash: '0x9', amountIn: '400', kind: 'trade' } } });
  await runSell(ctx, handle, { keystore });
  assert.equal(decode(sellsOf(sends)[0]).amountIn, 400n);
});

test('a refused step whose hash has a successful receipt reports mined and nothing is sent', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ allowance: { [W1]: MaxUint256 }, receipt: { status: '0x1', blockNumber: '0x1' },
    steps: { 'sell:w1': { status: 'refused', hash: '0x9', amountIn: '400', kind: 'trade' } } });
  await runSell(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
  assert.equal(job.steps['sell:w1'].status, 'mined');
  assert.equal(job.data.result[0].status, 'mined');
});

test('a reverted step (0x0 receipt) is sold again for the recorded amount', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ pct: 50, bal: { [W1]: 800n }, allowance: { [W1]: MaxUint256 }, receipt: { status: '0x0', blockNumber: '0x1' },
    steps: { 'sell:w1': { status: 'reverted', hash: '0x9', amountIn: '400', kind: 'trade' } } });
  await runSell(ctx, handle, { keystore });
  assert.equal(sellsOf(sends).length, 1);
  assert.equal(decode(sellsOf(sends)[0]).amountIn, 400n);
  assert.equal(job.data.result[0].status, 'mined');
});

test('an approval left sent is resent and settled even though the allowance already reads max', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ allowance: { [W1]: MaxUint256 },
    steps: { 'approveSell:w1': { status: 'sent', hash: '0x7', nonce: 2, raw: '0xraw', kind: 'approval' } } });
  ctx.sender.resend = async (o) => { sends.push({ from: o.address, resent: true, kind: o.kind }); await o.persist({ status: 'mined', hash: o.hash, nonce: o.nonce, receipt: { blockNumber: '0x1', gasUsed: '0x1' } }); return {}; };
  await runSell(ctx, handle, { keystore });
  assert.equal(job.steps['approveSell:w1'].status, 'mined');
  assert.deepEqual(sends.map((s) => [s.kind, Boolean(s.resent)]), [['approval', true], ['trade', false]]);
});

test('a wallet whose approval is left in flight is reported unconfirmed', async () => {
  const { ctx, handle, keystore, job } = setup({ allowance: { [W1]: 0n },
    steps: { 'approveSell:w1': { status: 'sent', hash: '0x7', nonce: 2, raw: '0xraw', kind: 'approval' } } });
  ctx.sender.resend = async () => { throw new SendError('no receipt yet', { action: 'unconfirmed', maybeSent: true }); };
  await assert.rejects(() => runSell(ctx, handle, { keystore }), /1 of 1 sells failed/);
  assert.equal(job.data.result[0].status, 'unconfirmed');
});

test('Stop during the approval send: no trade is sent', async () => {
  const { ctx, sends, handle, keystore, stop } = setup({ allowance: { [W1]: 0n } });
  const orig = ctx.sender.send;
  ctx.sender.send = async (o) => { const r = await orig(o); stop.v = true; return r; };
  await runSell(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.kind), ['approval']);
});

test('Stop before a retry: the re-quote is not signed', async () => {
  const { ctx, sends, handle, keystore, stop } = setup({ allowance: { [W1]: MaxUint256 }, failures: { w1: [refuse('Expired')] } });
  const orig = ctx.sender.send;
  ctx.sender.send = async (o) => { try { return await orig(o); } finally { stop.v = true; } };
  await runSell(ctx, handle, { keystore });
  assert.equal(sellsOf(sends).length, 1);
});

test('I2: a fresh sell records the deadline its bytes carry', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ timestamp: 7000, allowance: { [W1]: MaxUint256 } });
  await runSell(ctx, handle, { keystore });
  assert.equal(decode(sellsOf(sends)[0]).deadline, 7020n);
  assert.equal(job.steps['sell:w1'].deadline, 7020);
});
