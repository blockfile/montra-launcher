'use strict';
// The sell job over the real send layer: createSender, createNonces, createReceipts and the
// scheduler, against a fake chain and in virtual time. No stubbed sender.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Wallet, MaxUint256, getAddress } = require('ethers');
const T = require('../montra/trade');
const { runSell } = require('./sell');
const { createJobStore } = require('./store');
const { ERC20, ROUTER, HYPE } = require('../montra/abi');
const { createSender } = require('../send/sender');
const { createNonces } = require('../send/nonces');
const { createReceipts } = require('../send/receipts');
const { createScheduler } = require('../send/scheduler');
const { fakeChain } = require('../../test/helpers/fakeChain');
const { virtualClock } = require('../../test/helpers/virtualClock');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-sell-sender-'));
const TOKEN = '0x00000000000000000000000000000000000000a1';
const ROUTER_ADDR = '0x0000000000000000000000000000000000000f03';
const LENS_ADDR = '0x0000000000000000000000000000000000000f02';
const KEY = { currency0: HYPE, currency1: TOKEN, fee: 0x800000, tickSpacing: 200, hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' };
const DEV = new Wallet(`0x${'11'.repeat(32)}`);
const WALLETS = Array.from({ length: 8 }, (_, i) => new Wallet(`0x${(0x21 + i).toString(16).repeat(32)}`));
const IDS = WALLETS.map((_, i) => `w${i + 1}`);
const BY_ID = Object.fromEntries(IDS.map((id, i) => [id, WALLETS[i]]));
const QUOTE_OUT = ROUTER.getFunction('quoteExactIn').outputs;

const realView = T.tokenView;
test.before(() => { T.tokenView = async () => ({ key: KEY, quoteIsCurrency0: true, quote: HYPE }); });
test.after(() => { T.tokenView = realView; });

function realSetup({ ids = IDS, onSend, steps = {} } = {}) {
  const clock = virtualClock(1_800_000_000_000);
  const balances = new Map(WALLETS.map((w) => [w.address, 1000n]));
  const quotes = []; // { at, amountIn }
  const chain = fakeChain({
    now: clock.now,
    onSend,
    contracts: {
      [TOKEN]: { iface: ERC20, fns: {
        balanceOf: ([a]) => [balances.get(getAddress(a)) || 0n],
        allowance: () => [MaxUint256],
      } },
      [ROUTER_ADDR]: { iface: ROUTER, fns: {
        quoteExactIn: (args) => { quotes.push({ at: clock.now(), amountIn: BigInt(args[2]) }); return QUOTE_OUT.map((o, i) => (i === 0 ? 5000n : o.baseType === 'bool' ? false : 0n)); },
      } },
    },
  });
  const scheduler = createScheduler({ now: clock.now, sleep: clock.sleep });
  const receipts = createReceipts({ rpc: chain.rpc, sleep: clock.sleep, now: clock.now });
  const nonces = createNonces({ rpc: chain.rpc });
  const sender = createSender({ rpc: chain.rpc, scheduler, receipts, nonces, dryRun: false, sleep: clock.sleep });
  const store = createJobStore({ dir: fs.mkdtempSync(path.join(TMP, 'jobs-')), now: clock.now });
  const created = store.create('u', 'sell', { token: TOKEN, walletIds: ids, pct: 100, recipient: 'dev', slippageBps: 100, dryRun: false });
  store.update('u', created.id, (j) => { j.status = 'running'; Object.assign(j.steps, steps); });
  const handle = {
    id: created.id,
    get: () => store.get('u', created.id),
    update: (m) => store.update('u', created.id, m),
    shouldStop: () => false,
    log: (message) => store.update('u', created.id, (j) => { j.log.push({ at: clock.now(), message }); }),
  };
  const ctx = { read: chain.rpc, sender, scheduler, now: clock.now, sleep: clock.sleep, montra: { addresses: async () => ({ router: ROUTER_ADDR, lens: LENS_ADDR }) } };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV.address }), signer: (id) => BY_ID[id] };
  return { clock, chain, quotes, handle, ctx, store, job: () => handle.get(), run: () => clock.run(runSell(ctx, handle, { keystore })) };
}

const sellOf = (rec) => ROUTER.parseTransaction({ data: rec.tx.data }).args[0];

test('I5: 8 wallets sell in plan order, each quoted just before it signs, and no deadline is earlier than its scheduler slot', async () => {
  const s = realSetup();
  await s.run();
  const sells = s.chain.sent.filter((r) => getAddress(r.tx.to) === getAddress(ROUTER_ADDR));
  assert.equal(sells.length, 8);
  // The slot is when the send reached the RPC: the sender sends straight after scheduler.acquire.
  for (const rec of sells) {
    const deadlineMs = Number(sellOf(rec).deadline) * 1000;
    assert.ok(deadlineMs >= rec.at, `${rec.from}: deadline ${deadlineMs} is before its slot ${rec.at}`);
  }
  assert.deepEqual(sells.map((r) => r.from), WALLETS.map((w) => w.address), 'plan order');
  // Each wallet's quote is taken after the previous wallet's slot, so it prices the state it sends into.
  for (let k = 1; k < sells.length; k += 1) assert.ok(s.quotes[k].at >= sells[k - 1].at, `quote ${k + 1} came before sell ${k} was sent`);
  const job = s.job();
  assert.deepEqual(job.data.result.map((r) => r.status), IDS.map(() => 'mined'));
  for (const id of IDS) assert.equal(job.steps[`sell:${id}`].status, 'mined');
});

test('I5: a wallet refused before posting, or with nothing to sell, never holds the next wallet back', async () => {
  const { RpcError } = require('../rpc/client');
  const s = realSetup({
    ids: ['w1', 'w2', 'w3', 'w4'],
    onSend: (rec) => { if (rec.from === WALLETS[0].address) throw new RpcError({ code: -32000, message: 'gas', data: { montra: 'gas-low' } }); },
  });
  s.chain.handlers.eth_call = ((orig) => (params) => {
    // w3 holds nothing.
    const data = params[0].data;
    if (data.startsWith(ERC20.getFunction('balanceOf').selector) && ERC20.decodeFunctionData('balanceOf', data)[0] === WALLETS[2].address) {
      return ERC20.encodeFunctionResult('balanceOf', [0n]);
    }
    return orig(params);
  })(s.chain.handlers.eth_call);
  await assert.rejects(s.run(), /1 of 4 sells failed/);
  const sells = s.chain.sent.filter((r) => getAddress(r.tx.to) === getAddress(ROUTER_ADDR));
  assert.deepEqual(sells.map((r) => r.from), [WALLETS[1].address, WALLETS[3].address]);
  const job = s.job();
  assert.deepEqual(job.data.result.map((r) => r.status), ['failed', 'mined', 'skipped', 'mined']);
  // Refused before posting: the step is not pending, so it blocks nothing later.
  assert.equal(job.steps['sell:w1'].status, 'refused');
  assert.equal(job.steps['sell:w1'].code, 'gas-low');
});

// ---- I2: a sell whose bytes are past their deadline, with no receipt, can only revert.
const { keccak256 } = require('ethers');
const { RpcError } = require('../rpc/client');
const { ALL_ERRORS } = require('../montra/abi');
const { DROP_CONFIRM_MS } = require('./pending');

const START_S = 1_800_000_000; // realSetup's virtual clock, in seconds
async function oldSell(deadline, { nonce = 0 } = {}) {
  const tx = T.buildSell({ router: ROUTER_ADDR, key: KEY, quoteIsCurrency0: true, amountIn: 1000n, minOut: 4950n, recipient: DEV.address, deadline });
  const raw = await WALLETS[0].signTransaction({ type: 2, chainId: 99901, nonce, to: tx.to, data: tx.data, value: 0n, gasLimit: T.GAS.swapCap, maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 0n });
  return { status: 'sent', raw, hash: keccak256(raw), nonce, kind: 'trade', from: WALLETS[0].address, amountIn: '1000', deadline };
}
const sellsTo = (s) => s.chain.sent.filter((r) => getAddress(r.tx.to) === getAddress(ROUTER_ADDR));

test('I2: a resumed sell left sent past its deadline, with no receipt, is checked twice 15 s apart, marked expired, re-quoted and sold once', async () => {
  const old = await oldSell(START_S - 100);
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  await s.run();
  assert.equal(s.chain.attempts.some((a) => a.raw === old.raw), false, 'the expired bytes are never resent');
  const sells = sellsTo(s);
  assert.equal(sells.length, 1);
  assert.equal(sells[0].tx.nonce, 0, 'the nonce the dead bytes held');
  assert.ok(Number(sellOf(sells[0]).deadline) > old.deadline);
  assert.equal(sellOf(sells[0]).amountIn, 1000n, 'the recorded amount stands');
  assert.ok(sells[0].at - 1_800_000_000_000 >= DROP_CONFIRM_MS, 'only after a second check 15 s later');
  const step = s.job().steps['sell:w1'];
  assert.equal(step.status, 'mined');
  assert.equal(step.hash, sells[0].hash);
  assert.equal(step.deadline, Number(sellOf(sells[0]).deadline));
  assert.ok(s.job().log.some((l) => /expired/i.test(l.message)));
});

test('I2: a resumed sell still before its deadline is resent as it is, never re-signed', async () => {
  const old = await oldSell(START_S + 100);
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  await s.run();
  assert.deepEqual(s.chain.attempts.map((a) => a.raw), [old.raw]);
  assert.equal(s.job().steps['sell:w1'].status, 'mined');
  assert.equal(s.job().steps['sell:w1'].hash, old.hash);
});

// The resend of `old` reaches Montra only after its deadline: the clock passes it as the bytes
// arrive, and the chain itself answers Expired (it runs every send once before posting it).
function pastDeadlineAtResend(s, old, { then = () => {} } = {}) {
  const base = s.chain.handlers.eth_sendRawTransaction;
  s.chain.handlers.eth_sendRawTransaction = (params) => {
    if (params[0] === old.raw) { s.clock.advance((old.deadline - START_S + 100) * 1000); then(); }
    return base(params);
  };
}

test('I2: Montra answering Expired to a resend, with no receipt, is dead: re-quoted and sold once', async () => {
  // At the start the deadline has not passed, so the job's own check leaves the sell. The resend
  // reaches Montra after it (Expired), and the latest block read next is past it too.
  const old = await oldSell(START_S + 100);
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  pastDeadlineAtResend(s, old);
  await s.run();
  assert.deepEqual(s.chain.attempts.map((a) => a.raw === old.raw), [true, false]);
  assert.equal(sellsTo(s).length, 1);
  assert.equal(s.job().steps['sell:w1'].status, 'mined');
  assert.notEqual(s.job().steps['sell:w1'].hash, old.hash);
});

test('I2: an Expired answer to a resend is not dead when its receipt shows up: nothing is re-signed', async () => {
  const old = await oldSell(START_S + 100);
  // Past its deadline when Montra runs it, so only the receipt keeps it from being dead.
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  pastDeadlineAtResend(s, old, { then: () => s.chain.land(old.hash) });
  await assert.rejects(s.run(), /1 of 1 sells failed/);
  assert.equal(sellsTo(s).length, 0, 'no second sell');
  const step = s.job().steps['sell:w1'];
  assert.equal(step.hash, old.hash);
  assert.notEqual(step.status, 'expired');
});

test('I2: a sell past its deadline whose receipt shows up on the second check is recorded, never re-sold', async () => {
  const old = await oldSell(START_S - 100);
  let reads = 0;
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  const base = s.chain.handlers.eth_getTransactionReceipt;
  s.chain.handlers.eth_getTransactionReceipt = (params) => {
    if (params[0] === old.hash && (reads += 1) >= 2) s.chain.land(old.hash);
    return base(params);
  };
  await s.run();
  assert.equal(sellsTo(s).length, 0);
  assert.equal(s.job().steps['sell:w1'].status, 'mined');
  assert.equal(s.job().steps['sell:w1'].hash, old.hash);
});

// ---- A dead verdict needs the nonce unused at a block already past the deadline (pinned count).
const { assertNoPendingSends } = require('./pending');
const { toQuantity } = require('ethers');

// Every status the step takes, in order, through the job's own updates.
function traceStatus(s, key) {
  const seen = [];
  const update = s.handle.update;
  s.handle.update = (m) => { const j = update(m); seen.push(j.steps[key] && j.steps[key].status); return j; };
  return seen;
}
// The chain takes and lands `old` now, before its deadline, as it would have in the earlier run.
async function landNow(s, old) {
  await s.chain.rpc.call('eth_sendRawTransaction', [old.raw]);
  assert.ok(s.chain.receipts.get(old.hash), 'the old sell landed');
}
// A lagging or still-indexing read node: no receipt for `hash` while hidden() is true.
function hideReceipt(s, hash, hidden) {
  const base = s.chain.handlers.eth_getTransactionReceipt;
  s.chain.handlers.eth_getTransactionReceipt = (params) => (params[0] === hash && hidden() ? null : base(params));
}
const pinnedCounts = (s) => s.chain.rpc.calls.filter((c) => c.method === 'eth_getTransactionCount' && /^0x/.test(c.params[1]));

test('a sell that landed at its nonce, with every receipt and tx-by-hash read null past its deadline, is never expired or sold again', async () => {
  const old = await oldSell(START_S + 10, { nonce: 0 });
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  await landNow(s, old);
  let hidden = true;
  hideReceipt(s, old.hash, () => hidden);
  s.clock.advance(60_000); // the chain is now past the old deadline
  const seen = traceStatus(s, 'sell:w1');
  const taken = s.chain.sent.length;
  await assert.rejects(s.run(), /1 of 1 sells failed/);
  assert.equal(s.chain.sent.length, taken, 'no second sell was posted');
  assert.ok(pinnedCounts(s).length >= 1, 'the nonce was read pinned to a block');
  assert.equal(seen.includes('expired'), false, `statuses: ${seen.join(', ')}`);
  let step = s.job().steps['sell:w1'];
  assert.equal(step.hash, old.hash);
  assert.equal(step.status, 'sent', 'left pending: the guard\'s nonce rule, or the receipt, settles it');
  // The read node catches up: the next Resume records the sell that landed, and still sells nothing.
  hidden = false;
  await s.run();
  step = s.job().steps['sell:w1'];
  assert.equal(step.status, 'mined');
  assert.equal(step.hash, old.hash);
  assert.equal(s.chain.sent.length, taken);
});

test('a truly dead sell (past its deadline, nonce unused at that block, no receipt): two pinned checks 15 s apart, expired, re-quoted and sold once', async () => {
  const old = await oldSell(START_S - 100);
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  const seen = traceStatus(s, 'sell:w1');
  await s.run();
  assert.ok(seen.includes('expired'), `statuses: ${seen.join(', ')}`);
  assert.equal(s.quotes.length, 1, 're-quoted once');
  assert.equal(sellsTo(s).length, 1, 'sold once');
  assert.equal(s.chain.attempts.some((a) => a.raw === old.raw), false);
  // Each check: the latest block first, then the count pinned to that block's number.
  const calls = s.chain.rpc.calls;
  const pins = calls.map((c, i) => ({ c, i })).filter(({ c }) => c.method === 'eth_getTransactionCount' && /^0x/.test(c.params[1]));
  assert.equal(pins.length, 2, 'one pinned count per check');
  for (const { c, i } of pins) {
    const block = calls.slice(0, i).reverse().find((x) => x.method === 'eth_getBlockByNumber');
    assert.ok(block, 'a block was read before the count');
    assert.equal(c.params[0], WALLETS[0].address);
  }
  assert.ok(s.job().log.some((l) => /expired/i.test(l.message)));
  assert.equal(s.job().steps['sell:w1'].status, 'mined');
});

test('a pinned count the read node cannot answer (it lacks the block) is no dead verdict: nothing is re-signed', async () => {
  const old = await oldSell(START_S - 100);
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  // The block comes from a node ahead of the one that answers the count.
  const base = s.chain.handlers.eth_getBlockByNumber;
  s.chain.handlers.eth_getBlockByNumber = (params) => ({ ...base(params), number: toQuantity(0x100000) });
  const seen = traceStatus(s, 'sell:w1');
  await assert.rejects(s.run(), /1 of 1 sells failed/);
  assert.equal(sellsTo(s).length, 0, 'no sell was posted');
  assert.equal(seen.includes('expired'), false, `statuses: ${seen.join(', ')}`);
  assert.ok(pinnedCounts(s).length >= 1);
  assert.equal(s.job().steps['sell:w1'].hash, old.hash);
  assert.equal(s.job().steps['sell:w1'].status, 'sent');
});

test('Montra answering Expired to a resend while the read node shows its nonce used: not dead, nothing re-signed', async () => {
  const old = await oldSell(START_S + 100);
  // Past its deadline when Montra runs it, so only the nonce keeps it from being dead.
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  pastDeadlineAtResend(s, old);
  const base = s.chain.handlers.eth_getTransactionCount;
  s.chain.handlers.eth_getTransactionCount = (params) => (/^0x/.test(params[1]) ? '0x1' : base(params));
  const seen = traceStatus(s, 'sell:w1');
  await assert.rejects(s.run(), /1 of 1 sells failed/);
  assert.equal(sellsTo(s).length, 0, 'no second sell');
  assert.deepEqual(s.chain.attempts.map((a) => a.raw === old.raw), [true], 'only the old bytes were tried');
  assert.equal(seen.includes('expired'), false);
  assert.equal(s.job().steps['sell:w1'].hash, old.hash);
});

test('a sell the guard retires for a new job is dropped, and resuming its old job signs nothing for it', async () => {
  const old = await oldSell(START_S - 100);
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  const ctx = { ...s.ctx, jobs: s.store };
  await assert.rejects(assertNoPendingSends(ctx, 'u', [WALLETS[0].address]), (e) => e.status === 409 && /Checking an earlier send/.test(e.message));
  s.clock.advance(DROP_CONFIRM_MS);
  await assertNoPendingSends(ctx, 'u', [WALLETS[0].address]);
  assert.equal(s.job().steps['sell:w1'].status, 'dropped');
  // A replacement sell would run now. Later, Resume on the old job:
  await s.run();
  assert.equal(s.quotes.length, 0, 'not re-quoted');
  assert.deepEqual(s.chain.attempts, [], 'nothing signed or sent for it');
  assert.equal(s.job().steps['sell:w1'].status, 'dropped');
  assert.equal(s.job().steps['sell:w1'].hash, old.hash);
  assert.deepEqual(s.job().data.result.map((r) => r.status), ['dropped']);
});

// ---- Montra's Expired answer is dead only if the latest block read next is past the deadline:
// only such a block is at or after any block the trade could have landed in.
const expiredRefusal = (deadline) => new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('Expired', [BigInt(deadline)]) });

test('Montra answering Expired to a resend while the read node\'s latest block predates the landing (not past the deadline): no expiry, no second sell', async () => {
  const old = await oldSell(START_S + 10, { nonce: 0 });
  const s = realSetup({ ids: ['w1'], steps: { 'sell:w1': old } });
  await landNow(s, old); // landed in block L, before its deadline
  const L = Number(BigInt(s.chain.receipts.get(old.hash).blockNumber));
  hideReceipt(s, old.hash, () => true);
  s.clock.advance(60_000); // the chain and Montra are past the deadline
  // The read node's latest block is L-1, at a time not past the deadline: the count pinned to it
  // is 0. It lags through the job's own check and the read right after Montra's answer.
  let lagging = Infinity;
  const baseBlock = s.chain.handlers.eth_getBlockByNumber;
  s.chain.handlers.eth_getBlockByNumber = (p) => (lagging-- > 0 ? { number: toQuantity(L - 1), timestamp: toQuantity(START_S), baseFeePerGas: toQuantity(500_000_000n) } : baseBlock(p));
  const baseSend = s.chain.handlers.eth_sendRawTransaction;
  s.chain.handlers.eth_sendRawTransaction = (p) => { if (p[0] === old.raw) { lagging = 1; throw expiredRefusal(old.deadline); } return baseSend(p); };
  const seen = traceStatus(s, 'sell:w1');
  const taken = s.chain.sent.length;
  await assert.rejects(s.run(), /1 of 1 sells failed/);
  assert.equal(s.chain.sent.length, taken, 'no second sell was posted');
  assert.equal(seen.includes('expired'), false, `statuses: ${seen.join(', ')}`);
  assert.equal(s.job().steps['sell:w1'].hash, old.hash);
  assert.equal(s.job().steps['sell:w1'].status, 'sent');
});
