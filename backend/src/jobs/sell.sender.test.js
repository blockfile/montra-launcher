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
  return { clock, chain, quotes, handle, job: () => handle.get(), run: () => clock.run(runSell(ctx, handle, { keystore })) };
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
