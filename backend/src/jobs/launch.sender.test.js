'use strict';
// The launch job's wallet buys over the real send layer: createSender, createNonces,
// createReceipts and the scheduler, against a fake chain and in virtual time. The job is a
// resumed one whose launch is already confirmed, so it goes straight to the buys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Wallet, keccak256 } = require('ethers');
const T = require('../montra/trade');
const L = require('../montra/launch');
const { runLaunch } = require('./launch');
const { assertNoPendingSends, DROP_CONFIRM_MS } = require('./pending');
const { createJobStore } = require('./store');
const { ERC20, LENS, ROUTER, HYPE } = require('../montra/abi');
const { createSender } = require('../send/sender');
const { createNonces } = require('../send/nonces');
const { createReceipts } = require('../send/receipts');
const { createScheduler } = require('../send/scheduler');
const { fakeChain } = require('../../test/helpers/fakeChain');
const { virtualClock } = require('../../test/helpers/virtualClock');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-launch-sender-'));
const TOKEN = '0x00000000000000000000000000000000000000A1';
const ROUTER_ADDR = '0x0000000000000000000000000000000000000f03';
const LENS_ADDR = '0x0000000000000000000000000000000000000f02';
const KEY = { currency0: HYPE, currency1: TOKEN, fee: 0x800000, tickSpacing: 200, hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' };
const DEV = new Wallet(`0x${'11'.repeat(32)}`);
const W1 = new Wallet(`0x${'22'.repeat(32)}`);
const AMOUNT = 10n ** 17n;
const START_S = 1_800_000_000;
const QUOTE_OUT = ROUTER.getFunction('quoteExactIn').outputs;

const realView = T.tokenView;
test.before(() => { T.tokenView = async () => ({ key: KEY, quoteIsCurrency0: true, quote: HYPE, raw: { config: { earlyBuyFeeUntil: 0n } } }); });
test.after(() => { T.tokenView = realView; });

function realSetup({ steps = {} } = {}) {
  const clock = virtualClock(START_S * 1000);
  const quotes = []; // { at }
  const chain = fakeChain({
    now: clock.now,
    contracts: {
      [TOKEN]: { iface: ERC20, fns: { balanceOf: () => [0n] } },
      [LENS_ADDR]: { iface: LENS, fns: { buyFeeSchedule: () => [0n, 0n, 0n, 0n, 0n] } },
      [ROUTER_ADDR]: { iface: ROUTER, fns: {
        quoteExactIn: () => { quotes.push({ at: clock.now() }); return QUOTE_OUT.map((o, i) => (i === 0 ? 5000n : o.baseType === 'bool' ? false : 0n)); },
      } },
    },
  });
  const scheduler = createScheduler({ now: clock.now, sleep: clock.sleep });
  const receipts = createReceipts({ rpc: chain.rpc, sleep: clock.sleep, now: clock.now });
  const nonces = createNonces({ rpc: chain.rpc });
  const sender = createSender({ rpc: chain.rpc, scheduler, receipts, nonces, dryRun: false, sleep: clock.sleep });
  const store = createJobStore({ dir: fs.mkdtempSync(path.join(TMP, 'jobs-')), now: clock.now });
  const plan = {
    supply: (10n ** 27n).toString(), slippageBps: 100, approveAfterBuy: false, window: null,
    dev: { address: DEV.address }, quote: { address: HYPE, symbol: 'HYPE' },
    addresses: { router: ROUTER_ADDR, lens: LENS_ADDR },
    buys: [{ walletId: 'w1', address: W1.address, amountIn: AMOUNT.toString() }],
  };
  const launch = { token: TOKEN, poolId: L.poolIdOf(KEY), key: KEY, hash: `0x${'aa'.repeat(32)}`, block: 1, blockTime: START_S - 600 };
  const created = store.create('u', 'launch', { input: {}, plan, dryRun: false, historyRecorded: true, result: { launch, buys: [], teamPct: null, dryRun: false } });
  store.update('u', created.id, (j) => { j.status = 'running'; Object.assign(j.steps, steps); });
  const handle = {
    id: created.id,
    get: () => store.get('u', created.id),
    update: (m) => store.update('u', created.id, m),
    shouldStop: () => false,
    log: (message) => store.update('u', created.id, (j) => { j.log.push({ at: clock.now(), message }); }),
  };
  const ctx = { read: chain.rpc, sender, scheduler, now: clock.now, sleep: clock.sleep, config: { chainId: 99901, dryRun: false } };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV.address }), signer: (id) => (id === 'w1' ? W1 : DEV) };
  return { clock, chain, quotes, handle, ctx, store, job: () => handle.get(), run: () => clock.run(runLaunch(ctx, handle, { keystore })) };
}

// W1's buy from an earlier run, signed for real so its deadline can be read from the bytes.
async function oldBuy(deadline, { nonce = 0 } = {}) {
  const tx = T.buildBuy({ router: ROUTER_ADDR, key: KEY, quoteIsCurrency0: true, quote: HYPE, amountIn: AMOUNT, minOut: 4950n, recipient: W1.address, deadline });
  const raw = await W1.signTransaction({ type: 2, chainId: 99901, nonce, to: tx.to, data: tx.data, value: tx.value, gasLimit: T.GAS.swapCap, maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 0n });
  return { status: 'sent', raw, hash: keccak256(raw), nonce, kind: 'trade', from: W1.address, deadline };
}
const buysOf = (s) => s.chain.sent.filter((r) => r.from === W1.address);
const swapOf = (rec) => ROUTER.decodeFunctionData('swapExactIn', rec.tx.data)[0];
function traceStatus(s, key) {
  const seen = [];
  const update = s.handle.update;
  s.handle.update = (m) => { const j = update(m); seen.push(j.steps[key] && j.steps[key].status); return j; };
  return seen;
}
const pinnedCounts = (s) => s.chain.rpc.calls.filter((c) => c.method === 'eth_getTransactionCount' && /^0x/.test(c.params[1]));

test('a buy that landed at its nonce, with every receipt and tx-by-hash read null past its deadline, is never expired or bought again', async () => {
  const old = await oldBuy(START_S + 10);
  const s = realSetup({ steps: { 'buy:w1': old } });
  // The chain took and landed it in the earlier run, before its deadline.
  await s.chain.rpc.call('eth_sendRawTransaction', [old.raw]);
  let hidden = true;
  const base = s.chain.handlers.eth_getTransactionReceipt;
  s.chain.handlers.eth_getTransactionReceipt = (params) => (params[0] === old.hash && hidden ? null : base(params));
  s.clock.advance(60_000); // the chain is now past the old deadline
  const seen = traceStatus(s, 'buy:w1');
  await assert.rejects(s.run(), /1 of 1 wallets/);
  assert.equal(buysOf(s).length, 1, 'only the buy that landed; no second buy was posted');
  assert.ok(pinnedCounts(s).length >= 1, 'the nonce was read pinned to a block');
  assert.equal(seen.includes('expired'), false, `statuses: ${seen.join(', ')}`);
  assert.equal(s.job().steps['buy:w1'].hash, old.hash);
  assert.equal(s.job().steps['buy:w1'].status, 'sent');
  assert.equal(s.job().data.result.buys[0].status, 'unconfirmed');
  // The read node catches up: the next Resume records the buy that landed, and buys nothing.
  hidden = false;
  await s.run();
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  assert.equal(s.job().steps['buy:w1'].hash, old.hash);
  assert.equal(buysOf(s).length, 1);
});

test('a truly dead buy (past its deadline, nonce unused at that block, no receipt): two pinned checks 15 s apart, expired, re-priced and bought once', async () => {
  const old = await oldBuy(START_S - 100);
  const s = realSetup({ steps: { 'buy:w1': old } });
  const seen = traceStatus(s, 'buy:w1');
  await s.run();
  assert.ok(seen.includes('expired'), `statuses: ${seen.join(', ')}`);
  const pins = pinnedCounts(s);
  assert.equal(pins.length, 2, 'one pinned count per check');
  assert.ok(s.quotes.length === 1 && s.quotes[0].at - START_S * 1000 >= DROP_CONFIRM_MS, 're-priced once, after the second check');
  const buys = buysOf(s);
  assert.equal(buys.length, 1, 'bought once');
  assert.equal(buys[0].tx.nonce, 0, 'at the nonce the dead bytes held');
  assert.ok(Number(swapOf(buys[0]).deadline) > old.deadline);
  assert.equal(s.chain.attempts.some((a) => a.raw === old.raw), false, 'the dead bytes are never resent');
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  assert.equal(s.job().data.result.buys[0].status, 'mined');
});

test('a buy the guard retires for a new job is dropped, and resuming its old launch job signs nothing for it', async () => {
  const old = await oldBuy(START_S - 100);
  const s = realSetup({ steps: { 'buy:w1': old } });
  const ctx = { ...s.ctx, jobs: s.store };
  await assert.rejects(assertNoPendingSends(ctx, 'u', [W1.address]), (e) => e.status === 409 && /Checking an earlier send/.test(e.message));
  s.clock.advance(DROP_CONFIRM_MS);
  await assertNoPendingSends(ctx, 'u', [W1.address]);
  assert.equal(s.job().steps['buy:w1'].status, 'dropped');
  await s.run();
  assert.equal(s.quotes.length, 0, 'not re-priced');
  assert.deepEqual(s.chain.attempts, [], 'nothing signed or sent for it');
  assert.equal(s.job().steps['buy:w1'].status, 'dropped');
  assert.equal(s.job().steps['buy:w1'].hash, old.hash);
  assert.equal(s.job().data.result.buys[0].status, 'dropped');
});

// ---- Montra's Expired answer to a resent buy is dead only if the latest block read next is past
// the deadline: only such a block is at or after any block the buy could have landed in.
const { toQuantity } = require('ethers');
const { RpcError } = require('../rpc/client');
const { ALL_ERRORS } = require('../montra/abi');

test('Montra answering Expired to a resent buy while the read node\'s latest block predates the landing (not past the deadline): no expiry, no second buy', async () => {
  const old = await oldBuy(START_S + 10);
  const s = realSetup({ steps: { 'buy:w1': old } });
  await s.chain.rpc.call('eth_sendRawTransaction', [old.raw]); // landed in block L, before its deadline
  const L = Number(BigInt(s.chain.receipts.get(old.hash).blockNumber));
  const baseRc = s.chain.handlers.eth_getTransactionReceipt;
  s.chain.handlers.eth_getTransactionReceipt = (p) => (p[0] === old.hash ? null : baseRc(p));
  s.clock.advance(60_000); // the chain and Montra are past the deadline
  // The read node's latest block is L-1, at a time not past the deadline (the count pinned to it
  // is 0), through the job's own checks and the read right after Montra's answer.
  let lagging = Infinity;
  const baseBlock = s.chain.handlers.eth_getBlockByNumber;
  s.chain.handlers.eth_getBlockByNumber = (p) => (lagging-- > 0 ? { number: toQuantity(L - 1), timestamp: toQuantity(START_S), baseFeePerGas: toQuantity(500_000_000n) } : baseBlock(p));
  const baseSend = s.chain.handlers.eth_sendRawTransaction;
  s.chain.handlers.eth_sendRawTransaction = (p) => {
    if (p[0] === old.raw) { lagging = 1; throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('Expired', [BigInt(old.deadline)]) }); }
    return baseSend(p);
  };
  const seen = traceStatus(s, 'buy:w1');
  await assert.rejects(s.run(), /1 of 1 wallets/);
  assert.equal(buysOf(s).length, 1, 'only the buy that landed; no second buy was posted');
  assert.equal(seen.includes('expired'), false, `statuses: ${seen.join(', ')}`);
  assert.equal(s.job().steps['buy:w1'].hash, old.hash);
  assert.equal(s.job().steps['buy:w1'].status, 'sent');
});

test('control: Montra answering Expired to a resent buy, the latest block past its deadline, its nonce unused there and no receipt: expired, re-priced and bought once', async () => {
  const old = await oldBuy(START_S + 100);
  const s = realSetup({ steps: { 'buy:w1': old } });
  // At the start the deadline has not passed, so the job's own check leaves the buy. The resend
  // reaches Montra after it, and the chain itself answers Expired.
  const baseSend = s.chain.handlers.eth_sendRawTransaction;
  s.chain.handlers.eth_sendRawTransaction = (p) => { if (p[0] === old.raw) s.clock.advance(200_000); return baseSend(p); };
  const seen = traceStatus(s, 'buy:w1');
  await s.run();
  assert.ok(seen.includes('expired'), `statuses: ${seen.join(', ')}`);
  assert.deepEqual(s.chain.attempts.map((a) => a.raw === old.raw), [true, false]);
  const buys = buysOf(s);
  assert.equal(buys.length, 1, 'bought once');
  assert.equal(buys[0].tx.nonce, 0);
  assert.ok(Number(swapOf(buys[0]).deadline) > old.deadline);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
});
