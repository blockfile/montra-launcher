'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Wallet, getAddress, toQuantity, MaxUint256 } = require('ethers');
const { runLaunch, toBig, BUY_DEADLINE_S } = require('./launch');
const { preflight } = require('./preflight');
const { createJobStore } = require('./store');
const L = require('../montra/launch');
const T = require('../montra/trade');
const { FACTORY, POOL_MANAGER, LENS, ROUTER, REGISTRY: REGISTRY_ABI, ERC20, HYPE } = require('../montra/abi');
const { SendError } = require('../send/sender');
const { RpcError } = require('../rpc/client');
const { pctOfSupply } = require('../../../shared/supplyShare');
const { overlayRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');
const { makePreflightCtx, ADDR, MODS, REGISTRY, MONTRA, ONE, BASE_FEE, GAS_ESTIMATE } = require('../../test/helpers/preflightCtx');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-launchjob-'));
const keys = { dev: new Wallet(`0x${'11'.repeat(32)}`), w1: new Wallet(`0x${'22'.repeat(32)}`), w2: new Wallet(`0x${'33'.repeat(32)}`) };
const DEV = keys.dev.address;
const W1 = keys.w1.address;
const W2 = keys.w2.address;
const WALLETS = {
  dev: { id: 'dev', address: DEV, label: 'dev', role: 'dev' },
  w1: { id: 'w1', address: W1, label: 'one', role: 'bundle' },
  w2: { id: 'w2', address: W2, label: 'two', role: 'bundle' },
};
const keystore = (o = {}) => ({
  devWallet: () => o.dev || WALLETS.dev,
  bundleWallets: () => [WALLETS.w1, WALLETS.w2],
  signer: (id) => (o.signers && o.signers[id]) || keys[id],
});
const input = (o = {}) => ({
  name: 'Test', symbol: 'TST', description: '', socials: {}, logoURI: 'ipfs://logo', supplyTokens: '',
  quote: HYPE, tierPct: 1, windowSec: 0, feeRoute: { kind: 'dev' }, firstBuy: '1',
  buys: [{ walletId: 'w1', amount: '0.1' }, { walletId: 'w2', amount: '0.2' }], slippageBps: 100, approveAfterBuy: true, ...o,
});
// The pool after the launch, as a function of the quote put in so far: concave, so a naive
// per-wallet quote differs from the cumulative difference.
const K = 10n * ONE;
const POOL = (x) => (x * 1000n * K) / (K + x);
const GAS_LIMIT = (GAS_ESTIMATE * 13n + 9n) / 10n;
const H = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const OTHER = '0x00000000000000000000000000000000000000E1';
const T0 = 1_800_000_000;
const ok = (n) => ({ status: '0x1', blockNumber: toQuantity(n), gasUsed: '0x1', logs: [] });
const refusal = (name, { maybeSent = false, hash } = {}) => new SendError(`refused: ${name}`, { action: 'revert', code: 'revert', revert: { name }, hash, maybeSent });
const isProbe = (c) => c.method === 'eth_call' && c.params[0].data && c.params[0].data.startsWith(FACTORY.getFunction('launch').selector)
  && FACTORY.decodeFunctionData('launch', c.params[0].data)[0].firstBuyMinOut === MaxUint256;
const isSim = (c) => c.method === 'eth_call' && c.params[0].data && c.params[0].data.startsWith(FACTORY.getFunction('launch').selector)
  && FACTORY.decodeFunctionData('launch', c.params[0].data)[0].firstBuyMinOut !== MaxUint256;
const swapOf = (s) => ROUTER.decodeFunctionData('swapExactIn', s.tx.data)[0];

function poolView(key, quoteIsCurrency0, earlyBuyFeeUntil = 0) {
  const out = LENS.getFunction('tokenView').outputs[0];
  const fill = (p) => (p.baseType === 'tuple' ? p.components.map(fill) : p.baseType === 'bool' ? false : p.baseType === 'address' ? HYPE : 0n);
  const view = fill(out);
  const at = (n) => out.components.findIndex((c) => c.name === n);
  view[at('key')] = [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks];
  const cfgType = out.components[at('config')];
  const cfgVals = fill(cfgType);
  cfgVals[cfgType.components.findIndex((c) => c.name === 'quoteIsCurrency0')] = quoteIsCurrency0;
  cfgVals[cfgType.components.findIndex((c) => c.name === 'earlyBuyFeeUntil')] = BigInt(earlyBuyFeeUntil);
  view[at('config')] = cfgVals;
  return view;
}

// A plan from the real preflight (against preflightCtx), then a launch-side chain on top of it:
// the lens, router, registry and the new token; receipts; block time; and a recording sender
// that applies each transaction the way the chain would (and refuses a too-small minimum).
async function launchSetup(o = {}) {
  const pf = makePreflightCtx(o.state || {});
  if (o.prepare) o.prepare(pf);
  const plan = await preflight(pf, { keystore: keystore(), input: input(o.input) });
  if (o.expectOk !== false) assert.deepEqual(plan.errors, []);
  if (o.editPlan) o.editPlan(plan, pf);

  const fx = {
    window: o.window || 0, knownHook: o.knownHook ?? true, withInit: o.withInit ?? true,
    launchToken: o.receiptToken ? getAddress(o.receiptToken) : getAddress(plan.predicted.token),
    launchPool: o.receiptPool || plan.predicted.poolId,
    fail: o.fail || null, onResend: o.onResend || null, beforeTrade: o.beforeTrade || null, stop: o.stop || null,
    approvalTakes: o.approvalTakes ?? true,
  };
  const chain = { number: 0x1000, ts: T0, pool: 0n, launchedAt: null };
  const token = getAddress(plan.predicted.token);
  const key = plan.predicted.key;
  const quote = getAddress(plan.quote.address);
  const quoteIsCurrency0 = getAddress(key.currency0) === quote;
  const tokenBal = {};
  const receipts = {};
  const sends = [];
  const resends = [];
  const quotes = []; // { tag, amountIn, out }
  const schedules = [];
  const tokenApprovals = [];
  const scheduled = []; // the order buys reach the scheduler (right after their 'signed' record)
  const staleTags = []; // block tags of stale 'latest' answers handed out
  const views = { n: 0 };
  let staleLeft = o.staleAfterView || 0;
  const outFor = (x) => (o.quoteOut ? o.quoteOut(x, chain) : POOL(chain.pool + x) - POOL(chain.pool));

  const local = ethCallHandler({
    [ADDR.lens]: { iface: LENS, fns: {
      tokenView: () => { views.n += 1; return [poolView(o.viewKey || key, quoteIsCurrency0, o.viewUntil ? o.viewUntil(chain) : 0)]; },
      buyFeeSchedule: ([hook, poolId]) => {
        schedules.push({ hook: getAddress(hook), poolId, at: chain.ts });
        // A read node that has not applied the launch block yet answers zeros.
        if (o.lagSchedule && schedules.length <= o.lagSchedule) return [0n, 0n, 0n, 0n, 0n];
        return chain.launchedAt !== null && fx.window ? [990000n, 10000n, BigInt(chain.launchedAt), BigInt(chain.launchedAt + fx.window), 10000n] : [0n, 0n, 0n, 0n, 0n];
      },
    } },
    [ADDR.router]: { iface: ROUTER, fns: { quoteExactIn: (args) => [outFor(BigInt(args[2]))] } },
    [REGISTRY]: { iface: REGISTRY_ABI, fns: { isKnownHook: ([h]) => [fx.knownHook && getAddress(h) === MODS.hook] } },
    [token]: { iface: ERC20, fns: { balanceOf: ([a]) => [tokenBal[getAddress(a)] || 0n] } },
  });
  const mine = new Set([ADDR.lens, ADDR.router, REGISTRY, token].map((a) => getAddress(a)));
  const read = overlayRpc(pf.read, {
    eth_call: (params, next) => {
      const to = getAddress(params[0].to);
      if (!mine.has(to)) return next();
      const result = local(params);
      if (to === getAddress(ADDR.router)) {
        const args = ROUTER.decodeFunctionData('quoteExactIn', params[0].data);
        quotes.push({ tag: params[1], amountIn: BigInt(args[2]), out: ROUTER.decodeFunctionResult('quoteExactIn', result)[0] });
      }
      return result;
    },
    eth_getCode: ([a], next) => (chain.launchedAt !== null && getAddress(a) === fx.launchToken ? '0x6080' : next()),
    eth_getTransactionReceipt: ([h]) => receipts[h] || null,
    eth_getTransactionByHash: () => null,
    // An account's count at a block. The stub sender's nonces count every send, not one
    // account's, so a buy's nonce reads as unused unless a test says otherwise (o.countAt).
    eth_getTransactionCount: (params, next) => (params[1] === 'pending' ? next() : o.countAt ? o.countAt(params) : '0x0'),
    eth_getBlockByNumber: ([tag]) => {
      if (tag !== 'latest' && o.blockByNumberFails) throw new RpcError({ code: -32000, message: 'header not found' });
      // A lagging read node: after the pool became visible, some 'latest' answers are an old block.
      if (tag === 'latest' && staleLeft > 0 && views.n > 0) {
        staleLeft -= 1;
        const stale = toQuantity(chain.number - 50);
        staleTags.push(stale);
        return { number: stale, timestamp: toQuantity(chain.launchedAt + 1), baseFeePerGas: toQuantity(BASE_FEE) };
      }
      return { number: toQuantity(chain.number), timestamp: toQuantity(chain.ts), baseFeePerGas: toQuantity(BASE_FEE) };
    },
  });

  function landLaunch(firstBuyAmount) {
    chain.launchedAt = chain.ts;
    chain.pool = firstBuyAmount;
    const firstBuyOut = firstBuyAmount > 0n ? pf.state.curve(firstBuyAmount) : 0n;
    tokenBal[DEV] = firstBuyOut;
    chain.number += 1;
    const logs = [];
    const k = fx.launchToken === token ? key : L.poolKeyFor({ quote, token: fx.launchToken, hook: MODS.hook });
    if (fx.withInit) {
      const e = POOL_MANAGER.encodeEventLog('Initialize', [fx.launchPool, k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks, 1n, 0]);
      logs.push({ address: ADDR.poolManager, topics: e.topics, data: e.data });
    }
    const ev = FACTORY.encodeEventLog('TokenLaunched', [fx.launchToken, DEV, fx.launchPool, plan.row.id, quote, quoteIsCurrency0, BigInt(plan.supply), 169800, DEV, false, firstBuyAmount, firstBuyOut]);
    logs.push({ address: ADDR.factory, topics: ev.topics, data: ev.data });
    return { status: '0x1', blockNumber: toQuantity(chain.number), gasUsed: '0x1', logs };
  }

  // What the chain does with a transaction; throws the RPC's pre-posting refusal for a revert.
  function apply(rec, hash) {
    const { tx } = rec;
    if (rec.kind === 'launch') return landLaunch(FACTORY.decodeFunctionData('launch', tx.data)[0].firstBuyAmount);
    if (rec.kind === 'approval') {
      const [spender, amount] = ERC20.decodeFunctionData('approve', tx.data);
      if (getAddress(tx.to) === getAddress(MONTRA)) {
        if (fx.approvalTakes) pf.state.erc20[`${rec.from}>${getAddress(spender)}`] = amount;
      } else tokenApprovals.push({ from: rec.from, token: getAddress(tx.to), spender: getAddress(spender), amount });
    }
    if (rec.kind === 'trade') {
      if (fx.beforeTrade) fx.beforeTrade(rec, chain);
      const s = swapOf(rec);
      if (BigInt(s.deadline) < BigInt(chain.ts)) throw refusal('Expired', { hash });
      const got = outFor(BigInt(s.amountIn));
      if (got < BigInt(s.minAmountOut)) throw refusal('TooLittleReceived', { hash });
      chain.pool += BigInt(s.amountIn);
      const to = getAddress(s.recipient);
      tokenBal[to] = (tokenBal[to] || 0n) + got;
    }
    chain.number += 1;
    return ok(chain.number);
  }

  const store = createJobStore({ dir: fs.mkdtempSync(path.join(TMP, 'jobs-')), now: () => 1 });
  const created = store.create('u', 'launch', { input: {}, plan, dryRun: Boolean(o.dryRun), ...(o.data || {}) });
  store.update('u', created.id, (j) => { j.status = 'running'; Object.assign(j.steps, o.steps || {}); });
  const windowTrace = [];
  const handle = {
    id: created.id,
    get: () => store.get('u', created.id),
    update: (m) => { const j = store.update('u', created.id, m); windowTrace.push(j.data.windowRemaining); return j; },
    shouldStop: () => Boolean(fx.stop && fx.stop()),
    log: (message) => store.update('u', created.id, (j) => { j.log.push({ at: 1, message }); }),
  };

  const ctx = {
    config: { ...pf.config, dryRun: Boolean(o.dryRun), ...(o.config || {}) },
    now: pf.now,
    read,
    montraCalls: [],
    sleep: async (ms) => { chain.ts += Math.max(1, Math.round(ms / 1000)); chain.number += 1; },
    rpcHealth: pf.rpcHealth,
  };
  ctx.montra = {
    addresses: async (opts) => { ctx.montraCalls.push(['addresses', opts]); return o.addresses || ADDR; },
    menu: async (opts) => { ctx.montraCalls.push(['menu', opts]); return pf.state.menu; },
    quotes: pf.montra.quotes,
  };
  ctx.sender = {
    async send(s) {
      const tx = typeof s.tx === 'function' ? s.tx({ maxFeePerGas: 2n * BASE_FEE }) : s.tx;
      const rec = { from: getAddress(s.wallet.address), kind: s.kind, priority: s.priority, tx, at: chain.ts, plan: handle.get().data.plan, readsBefore: read.calls.length };
      sends.push(rec);
      const n = sends.length;
      const hash = H(n);
      const raw = `0xraw${n}`;
      // The real sender reads the fees and the nonce here, before it signs; it may throw.
      if (o.beforeSign) await o.beforeSign(rec);
      if (ctx.config.dryRun) {
        await s.persist({ status: 'signed', hash, nonce: n, dryRun: true });
        return { dryRun: true, hash, nonce: n, raw };
      }
      await s.persist({ status: 'signed', raw, hash, nonce: n });
      // The real sender calls scheduler.acquire straight after this record, with no await between.
      scheduled.push([rec.kind, rec.from]);
      const err = fx.fail && fx.fail(rec, { hash, receipts, chain, sends });
      if (err) throw err;
      const receipt = apply(rec, hash);
      receipts[hash] = receipt;
      await s.persist({ status: 'sent', raw, hash, nonce: n });
      await s.persist({ status: 'mined', raw, hash, nonce: n, receipt });
      return { hash, nonce: n, raw, receipt };
    },
    async resend(s) {
      resends.push(s);
      const receipt = fx.onResend ? await fx.onResend(s, { landLaunch, chain }) : (chain.number += 1, ok(chain.number));
      receipts[s.hash] = receipt;
      await s.persist({ status: 'mined', raw: s.raw, hash: s.hash, nonce: s.nonce, receipt });
      return { hash: s.hash, nonce: s.nonce, raw: s.raw, receipt };
    },
  };
  const history = { entries: [], record(e) { this.entries.push(e); } };
  const ks = o.keystore || keystore();
  return {
    pf, plan, ctx, handle, sends, resends, receipts, quotes, schedules, tokenApprovals, tokenBal, chain, fx, history, windowTrace, token, landLaunch, scheduled, staleTags,
    run: () => runLaunch(ctx, handle, { keystore: ks, history }),
    job: () => handle.get(),
    trades: () => sends.filter((s) => s.kind === 'trade'),
    of: (kind, from) => sends.filter((s) => s.kind === kind && (!from || s.from === from)),
  };
}

// An ERC-20 (MONTRA) row whose dev has not approved the factory yet.
const erc20 = {
  input: { quote: MONTRA },
  prepare: (pf) => {
    pf.state.erc20[DEV] = 10n * ONE;
    for (const w of [W1, W2]) { pf.state.erc20[w] = ONE; pf.state.erc20[`${w}>${getAddress(ADDR.router)}`] = MaxUint256; }
  },
};

// ---------------------------------------------------------------- 1. happy path

test('1. happy path, no window: one launch from dev, a buy per wallet priced at one block, then a sell approval after each buy', async () => {
  const s = await launchSetup();
  const { plan } = s;
  await s.run();

  const launches = s.of('launch');
  assert.equal(launches.length, 1);
  const [launch] = launches;
  assert.equal(s.sends[0], launch);
  assert.equal(launch.from, DEV);
  assert.equal(launch.priority, 0);
  assert.equal(launch.tx.to, ADDR.factory);
  assert.equal(launch.tx.data, L.encodeLaunch(toBig(plan.params)));
  assert.equal(launch.tx.value, BigInt(plan.value));
  assert.equal(launch.tx.gasLimit, BigInt(plan.gasLimit));
  assert.equal(launch.tx.gasLimit, GAS_LIMIT);

  // Live state was re-read fresh, and the exact launch simulated, before signing.
  assert.deepEqual(s.ctx.montraCalls.slice(0, 2), [['addresses', { fresh: true }], ['menu', { fresh: true }]]);
  const before = s.ctx.read.calls.slice(0, launch.readsBefore);
  assert.ok(before.some((c) => c.method === 'eth_call' && c.params[0].data === FACTORY.encodeFunctionData('launchFee')));
  assert.ok(before.some((c) => isSim(c) && c.params[0].from === DEV && BigInt(c.params[0].value) === BigInt(plan.value)));

  // Buys: one per wallet, after the launch, at one pinned block, minimums from the cumulative burst.
  const trades = s.trades();
  assert.deepEqual(trades.map((t) => t.from), [W1, W2]);
  const burst = s.quotes.slice(0, 2);
  assert.equal(new Set(burst.map((q) => q.tag)).size, 1);
  assert.match(burst[0].tag, /^0x[0-9a-f]+$/);
  const B0 = BigInt(plan.firstBuy.amountIn);
  const [a1, a2] = plan.buys.map((b) => BigInt(b.amountIn));
  const expected = [POOL(B0 + a1) - POOL(B0), POOL(B0 + a1 + a2) - POOL(B0 + a1)];
  trades.forEach((t, k) => {
    const sw = swapOf(t);
    assert.equal(t.priority, 0);
    assert.equal(t.tx.to, ADDR.router);
    assert.equal(t.tx.value, [a1, a2][k]); // HYPE row: value = amountIn exactly
    assert.equal(t.tx.gasLimit, T.GAS.swapCap);
    assert.equal(sw.amountIn, [a1, a2][k]);
    assert.equal(sw.minAmountOut, (expected[k] * 9900n) / 10000n);
    assert.equal(sw.recipient, [W1, W2][k]);
    assert.equal(sw.deadline, BigInt(T0 + BUY_DEADLINE_S));
    assert.equal(sw.zeroForOne, true);
  });
  assert.equal(BUY_DEADLINE_S, 300);

  // A sell approval after each wallet's own buy: approve(router, max) on the new token.
  for (const w of [W1, W2]) {
    const buyAt = s.sends.findIndex((x) => x.kind === 'trade' && x.from === w);
    const appr = s.sends.findIndex((x) => x.kind === 'approval' && x.from === w);
    assert.ok(appr > buyAt, `approval for ${w} comes after its buy`);
    const a = s.sends[appr];
    assert.equal(a.tx.to, s.token);
    assert.equal(a.tx.gasLimit, T.GAS.approve);
    assert.deepEqual(ERC20.decodeFunctionData('approve', a.tx.data).map(String), [getAddress(ADDR.router), MaxUint256].map(String));
  }

  const r = s.job().data.result;
  assert.equal(r.dryRun, false);
  assert.equal(r.launch.token, s.token);
  assert.equal(r.launch.poolId, plan.predicted.poolId);
  assert.deepEqual(r.launch.key, plan.predicted.key);
  assert.equal(typeof r.launch.block, 'number');
  assert.equal(r.launch.firstBuyOut, s.pf.state.curve(B0).toString());
  assert.deepEqual(r.buys.map((b) => [b.walletId, b.status, b.tokens, b.error]), [['w1', 'mined', expected[0].toString(), null], ['w2', 'mined', expected[1].toString(), null]]);
  assert.deepEqual(r.buys.map((b) => b.pctOfSupply), expected.map((e) => pctOfSupply(e, plan.supply)));
  assert.deepEqual(r.buys.map((b) => b.approval), ['mined', 'mined']);
  assert.equal(r.teamPct, pctOfSupply(s.pf.state.curve(B0) + expected[0] + expected[1], plan.supply));
  assert.equal(s.history.entries.length, 1);
  assert.equal(s.history.entries[0].result.token, s.token);
  assert.equal(s.job().status, 'running'); // the runner, not the job, writes the final status
});

test('approveAfterBuy off: buys only, no approvals', async () => {
  const s = await launchSetup({ input: { approveAfterBuy: false } });
  await s.run();
  assert.equal(s.trades().length, 2);
  assert.equal(s.of('approval').length, 0);
  assert.deepEqual(s.job().data.result.buys.map((b) => b.approval), [null, null]);
});

test('a launch with no wallet buys sends only the launch and reports the dev share', async () => {
  const s = await launchSetup({ input: { buys: [] } });
  await s.run();
  assert.deepEqual(s.sends.map((x) => x.kind), ['launch']);
  const r = s.job().data.result;
  assert.deepEqual(r.buys, []);
  assert.equal(r.teamPct, pctOfSupply(s.pf.state.curve(ONE), s.plan.supply));
});

// ---------------------------------------------------------------- 2. live values changed

for (const [what, change] of [
  ['the launch fee', (s) => { s.pf.state.launchFee = 5n; }],
  ["the row's totalFeePips", (s) => { s.pf.state.menu = s.pf.state.menu.map((r) => (r.id === s.plan.row.id ? { ...r, totalFeePips: 20000 } : r)); }],
  ['the factory address', (s) => { s.ctx.montra.addresses = async () => ({ ...ADDR, factory: OTHER }); }],
  ['launches switched off', (s) => { s.pf.state.launchEnabled = false; }],
  ["the row's module set", (s) => { s.pf.state.menu = s.pf.state.menu.map((r) => (r.id === s.plan.row.id ? { ...r, moduleSetId: 1 } : r)); }],
]) {
  test(`2. ${what} changed since preflight: the job fails with "run Preflight again" and nothing is sent`, async () => {
    const s = await launchSetup();
    change(s);
    await assert.rejects(s.run(), /run Preflight again/);
    assert.deepEqual(s.sends, []);
    assert.deepEqual(s.resends, []);
  });
}

test('the RPC not accepting sends stops the job before anything is signed', async () => {
  const s = await launchSetup();
  s.pf.state.health = { ok: true, sends: { enabled: false, reason: 'paused', retryAfter: 30 }, route: null, reason: 'paused' };
  await assert.rejects(s.run(), /not accepting sends.*paused/);
  assert.deepEqual(s.sends, []);
});

test('a launch that no longer simulates to the predicted token is never signed', async () => {
  const s = await launchSetup();
  s.pf.state.simToken = OTHER;
  await assert.rejects(s.run(), /not the predicted/);
  assert.deepEqual(s.sends, []);
});

test('a predicted token that already has code, with no launch on record, is never launched again', async () => {
  const s = await launchSetup();
  s.pf.state.code[s.token] = '0x6080';
  await assert.rejects(s.run(), /already has code/);
  assert.deepEqual(s.sends, []);
});

// ---------------------------------------------------------------- 3. receipt checks

for (const [what, opts, re] of [
  ['a different token', { receiptToken: OTHER }, /launched token .* differs from the prediction/],
  ['a different poolId', { receiptPool: H(0xbad) }, /differs from the prediction/],
  ['an unknown hook', { knownHook: false }, /not a known Montra hook/],
  ['no Initialize event (hook unknowable)', { withInit: false }, /no pool Initialize/],
]) {
  test(`3. a launch receipt with ${what} fails loudly and no buy is sent`, async () => {
    const s = await launchSetup(opts);
    await assert.rejects(s.run(), re);
    assert.equal(s.of('launch').length, 1);
    assert.deepEqual(s.trades(), []);
    assert.equal(s.of('approval').length, 0);
    assert.equal(s.job().data.result, undefined);
  });
}

test('the lens reporting another pool for the token stops before any buy', async () => {
  const s = await launchSetup({ viewKey: { currency0: HYPE, currency1: OTHER, fee: 0x800000, tickSpacing: 200, hooks: MODS.hook } });
  await assert.rejects(s.run(), /different pool/);
  assert.deepEqual(s.trades(), []);
});

// ---------------------------------------------------------------- 4. window

test('4. window row: the buys wait until the latest block time reaches the window end; windowRemaining counts down to 0', async () => {
  const s = await launchSetup({ input: { windowSec: 5 }, window: 5 });
  assert.deepEqual(s.plan.window, { seconds: 5 });
  await s.run();
  const launchedAt = s.chain.launchedAt;
  assert.equal(launchedAt, T0);
  const trades = s.trades();
  assert.equal(trades.length, 2);
  assert.ok(trades.every((t) => t.at >= launchedAt + 5), 'no buy inside the window');
  const seen = s.windowTrace.filter((v, i, a) => v !== undefined && v !== a[i - 1]);
  assert.deepEqual(seen, [5, 4, 3, 2, 1, 0]);
  assert.equal(s.job().data.windowRemaining, 0);
  assert.ok(s.schedules.length >= 1);
  assert.deepEqual({ hook: s.schedules[0].hook, poolId: s.schedules[0].poolId }, { hook: MODS.hook, poolId: s.plan.predicted.poolId });
  // priced after the window, at its end time
  assert.ok(trades.every((t) => swapOf(t).deadline >= BigInt(launchedAt + 5 + BUY_DEADLINE_S)));
});

test('a window the plan did not expect is still waited out before any buy', async () => {
  const s = await launchSetup({ window: 3 });
  assert.equal(s.plan.window, null);
  await s.run();
  assert.ok(s.trades().every((t) => t.at >= s.chain.launchedAt + 3));
});

test('a stop during the window ends the wait without buying', async () => {
  const holder = {};
  const s = await launchSetup({ input: { windowSec: 5 }, window: 5, stop: () => holder.s.windowTrace.includes(5) });
  holder.s = s;
  await assert.rejects(s.run(), /Stopped during the anti-snipe window/);
  assert.deepEqual(s.trades(), []);
});

// ---------------------------------------------------------------- fix round 1: the window end

const tradesAtOrAfter = (s, end) => s.trades().length > 0 && s.trades().every((t) => t.at >= end && swapOf(t).deadline >= BigInt(end + BUY_DEADLINE_S));

for (const lag of [1, 3]) {
  test(`a planned 5 s window whose first ${lag} lens read(s) answer zero (node behind) is not "no window": no trade before its end`, async () => {
    const s = await launchSetup({ input: { windowSec: 5 }, window: 5, lagSchedule: lag });
    await s.run();
    const end = s.chain.launchedAt + 5;
    assert.equal(s.trades().length, 2);
    assert.ok(tradesAtOrAfter(s, end), JSON.stringify(s.trades().map((t) => t.at)));
    assert.ok(s.schedules.length > lag);
    assert.equal(s.job().data.windowRemaining, 0);
  });
}

test('a planned window the lens never shows fails closed, and no buy is sent', async () => {
  const s = await launchSetup({ input: { windowSec: 5 }, window: 5, lagSchedule: Infinity });
  await assert.rejects(s.run(), /has not shown this pool's anti-snipe window.*No buy was sent/);
  assert.deepEqual(s.trades(), []);
});

test('the window end is the later of launch block time + window and the lens endsAt', async () => {
  const later = await launchSetup({ input: { windowSec: 5 }, window: 8 }); // the lens says 8 s
  await later.run();
  assert.ok(tradesAtOrAfter(later, later.chain.launchedAt + 8));
  const sooner = await launchSetup({ input: { windowSec: 5 }, window: 2 }); // the lens says 2 s, the plan 5 s
  await sooner.run();
  assert.ok(tradesAtOrAfter(sooner, sooner.chain.launchedAt + 5));
});

test("the lens is read with the confirmed pool key's hook", async () => {
  const s = await launchSetup({ input: { windowSec: 5 }, window: 5 });
  await s.run();
  s.handle.update((j) => { j.data.plan.addresses.hook = OTHER; delete j.steps['buy:w2']; delete j.steps['approve:w2']; });
  const before = s.schedules.length;
  await s.run();
  assert.ok(s.schedules.length > before);
  assert.ok(s.schedules.every((x) => x.hook === MODS.hook && x.poolId === s.plan.predicted.poolId));
});

for (const windowSec of [5, 0]) {
  test(`the launch block time unreadable (${windowSec ? 'window' : 'no window'}): the job stops before any buy; resume confirms it later`, async () => {
    const opts = { input: { windowSec }, window: windowSec, blockByNumberFails: true };
    const s = await launchSetup(opts);
    await assert.rejects(s.run(), /block's time could not be read.*No buy was sent/);
    assert.equal(s.of('launch').length, 1);
    assert.deepEqual(s.trades(), []);
    assert.equal(s.job().data.result, undefined);
    opts.blockByNumberFails = false;
    await s.run();
    assert.equal(s.of('launch').length, 1, 'the launch is read back, never sent again');
    assert.equal(typeof s.job().data.result.launch.blockTime, 'number');
    assert.equal(s.trades().length, 2);
  });
}

test('a pinned block from before the window end (a lagging node) is never priced at: the buys re-pin', async () => {
  const s = await launchSetup({ input: { windowSec: 5 }, window: 5, staleAfterView: 2 });
  await s.run();
  const end = s.chain.launchedAt + 5;
  assert.equal(s.staleTags.length, 2);
  assert.ok(s.quotes.length >= 2);
  assert.ok(s.quotes.every((q) => !s.staleTags.includes(q.tag)), 'no quote at a stale block');
  assert.ok(tradesAtOrAfter(s, end));
});

test("the lens tokenView's earlyBuyFeeUntil also holds the buys back", async () => {
  const s = await launchSetup({ input: { windowSec: 5 }, window: 5, viewUntil: (chain) => chain.launchedAt + 9 });
  await s.run();
  assert.ok(tradesAtOrAfter(s, s.chain.launchedAt + 9));
});

// ---------------------------------------------------------------- fix round 1: buy entry order

test('buys enter the scheduler in plan order even when an earlier wallet is slower to sign; nobody is refused', async () => {
  const s = await launchSetup({ beforeSign: async (rec) => { if (rec.kind === 'trade' && rec.from === W1) await new Promise((r) => setTimeout(r, 25)); } });
  await s.run();
  assert.deepEqual(s.scheduled.filter(([k]) => k === 'trade').map(([, f]) => f), [W1, W2]);
  assert.equal(s.of('trade', W1).length, 1);
  assert.equal(s.of('trade', W2).length, 1);
  assert.ok(!s.job().log.some((l) => /refused/.test(l.message)));
  const B0 = BigInt(s.plan.firstBuy.amountIn);
  const [a1, a2] = s.plan.buys.map((b) => BigInt(b.amountIn));
  assert.deepEqual(s.job().data.result.buys.map((b) => b.tokens), [POOL(B0 + a1) - POOL(B0), POOL(B0 + a1 + a2) - POOL(B0 + a1)].map(String));
});

test('a wallet whose buy throws before signing never blocks the next wallet', { timeout: 10_000 }, async () => {
  const s = await launchSetup({ beforeSign: async (rec) => { if (rec.kind === 'trade' && rec.from === W1) throw new Error('fee read failed'); } });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  assert.equal(s.of('trade', W2).length, 1);
  const [b1, b2] = s.job().data.result.buys;
  assert.equal(b1.status, 'failed');
  assert.match(b1.error, /fee read failed/);
  assert.equal(b2.status, 'mined');
});

test('a wallet with only its sell approval left does not hold the next wallet\'s buy behind that approval', { timeout: 10_000 }, async () => {
  const s = await launchSetup();
  await s.run();
  s.handle.update((j) => { delete j.steps['approve:w1']; delete j.steps['buy:w2']; delete j.steps['approve:w2']; });
  let releaseApproval;
  const approvalGate = new Promise((r) => { releaseApproval = r; });
  s.fx.fail = null;
  const before = s.sends.length;
  // W1's approval stalls until W2's buy has been signed: a gate held to the approval would deadlock.
  s.ctx.sender.send = ((send) => async (o) => {
    if (o.kind === 'approval' && getAddress(o.wallet.address) === W1) await approvalGate;
    if (o.kind === 'trade' && getAddress(o.wallet.address) === W2) setImmediate(releaseApproval);
    return send(o);
  })(s.ctx.sender.send.bind(s.ctx.sender));
  await s.run();
  assert.deepEqual(s.sends.slice(before).map((x) => [x.kind, x.from]).filter(([k]) => k === 'trade'), [['trade', W2]]);
  assert.equal(s.job().data.result.buys[0].approval, 'mined');
});

// ---------------------------------------------------------------- 5. buy retries

const nth = (sends, from) => sends.filter((x) => x.kind === 'trade' && x.from === from).length;

test('5a. a buy refused with TooLittleReceived (nothing posted) is re-quoted once at latest and re-sent', async () => {
  const s = await launchSetup({
    fail: (rec, { chain, hash }) => {
      if (rec.kind === 'trade' && rec.from === W1 && nth(s.sends, W1) === 1) { chain.pool += ONE / 100n; return refusal('TooLittleReceived', { hash }); }
      return null;
    },
  });
  await s.run();
  const w1 = s.of('trade', W1);
  assert.equal(w1.length, 2);
  // The burst priced a1 at its pinned block; the retry re-quotes a1 at the latest block, pinned too.
  const [burst, fresh] = s.quotes.filter((q) => q.amountIn === BigInt(s.plan.buys[0].amountIn));
  assert.ok(fresh, 'the retry re-quoted');
  assert.match(fresh.tag, /^0x[0-9a-f]+$/, 'pinned to the latest block, never the tag "latest"');
  assert.ok(fresh.out < burst.out, 'priced after the price moved, not the burst quote reused');
  assert.equal(swapOf(w1[1]).minAmountOut, (fresh.out * 9900n) / 10000n);
  assert.equal(s.job().data.result.buys[0].status, 'mined');
  assert.equal(s.job().data.result.buys[1].status, 'mined');
  assert.equal(s.of('approval', W1).length, 1);
});

test('5a. a buy refused as Expired gets a fresh deadline from the latest block', async () => {
  // One wallet: a clock jump would expire every in-flight buy, and their concurrent re-quotes race.
  const s = await launchSetup({
    input: { buys: [{ walletId: 'w1', amount: '0.1' }] },
    fail: (rec, { chain, hash }) => {
      if (rec.kind === 'trade' && rec.from === W1 && nth(s.sends, W1) === 1) { chain.ts += 400; return refusal('Expired', { hash }); }
      return null;
    },
  });
  await s.run();
  const w1 = s.of('trade', W1);
  assert.equal(w1.length, 2);
  assert.equal(swapOf(w1[0]).deadline, BigInt(T0 + 300));
  assert.equal(swapOf(w1[1]).deadline, BigInt(T0 + 400 + 300));
});

test('5b. a second refusal marks that wallet failed, and the other wallet still buys', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'trade' && rec.from === W1 ? refusal('TooLittleReceived', { hash }) : null) });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  assert.equal(s.of('trade', W1).length, 2);
  assert.equal(s.of('trade', W2).length, 1);
  const [b1, b2] = s.job().data.result.buys;
  assert.equal(b1.status, 'failed');
  assert.match(b1.error, /TooLittleReceived/);
  assert.equal(b2.status, 'mined');
  assert.equal(s.of('approval', W1).length, 0);
  assert.equal(s.of('approval', W2).length, 1);
});

test('5c. a refusal with maybeSent true is never re-quoted: the wallet fails after one send', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'trade' && rec.from === W1 ? refusal('TooLittleReceived', { hash, maybeSent: true }) : null) });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  assert.equal(s.of('trade', W1).length, 1);
  // The wallet did not finish; its bytes may be on the wire, so it reads 'unconfirmed', not 'failed'.
  assert.equal(s.job().data.result.buys[0].status, 'unconfirmed');
  assert.match(s.job().data.result.buys[0].error, /TooLittleReceived/);
  assert.equal(s.of('trade', W2).length, 1);
});

test('5c. any other send failure (not TooLittleReceived / Expired) is never re-signed', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'trade' && rec.from === W1 ? new SendError('funds', { action: 'funds', code: 'funds', hash }) : null) });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  assert.equal(s.of('trade', W1).length, 1);
});

test('5d. a refused buy whose recorded hash already has a receipt is not bought twice, and stays not bought on resume', async () => {
  const s = await launchSetup({
    fail: (rec, { hash, receipts }) => {
      if (rec.kind === 'trade' && rec.from === W1 && nth(s.sends, W1) === 1) { receipts[hash] = ok(7); return refusal('TooLittleReceived', { hash }); }
      return null;
    },
  });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  assert.equal(s.of('trade', W1).length, 1);
  const b1 = s.job().data.result.buys[0];
  assert.match(b1.error, /already landed; not buying twice/);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  // Resume: the landed buy is skipped; only its sell approval is sent.
  await s.run();
  assert.equal(s.of('trade', W1).length, 1);
  assert.equal(s.of('trade', W2).length, 1);
  assert.equal(s.of('approval', W1).length, 1);
});

test('a buy step refused in an earlier run whose hash has a receipt is recorded mined on resume, never re-bought', async () => {
  const s = await launchSetup();
  await s.run();
  s.handle.update((j) => { j.steps['buy:w1'] = { status: 'refused', hash: H(0x55), nonce: 2, kind: 'trade', from: W1, raw: '0xR' }; delete j.steps['approve:w1']; });
  s.receipts[H(0x55)] = ok(9);
  await s.run();
  assert.equal(s.of('trade', W1).length, 1);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  assert.equal(s.of('approval', W1).length, 2);
});

test('a buy step refused in an earlier run with no receipt is bought again on resume (nothing was posted)', async () => {
  const s = await launchSetup();
  await s.run();
  s.handle.update((j) => { j.steps['buy:w1'] = { status: 'refused', hash: H(0x56), nonce: 2, kind: 'trade', from: W1, raw: '0xR' }; });
  await s.run();
  assert.equal(s.of('trade', W1).length, 2);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
});

test('a failed sell approval after a landed buy: the wallet shows mined with the error, and resume retries only the approval', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'approval' && rec.from === W1 && s.of('approval', W1).length === 1 ? new SendError('funds', { action: 'funds', code: 'funds', hash }) : null) });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  const b1 = s.job().data.result.buys[0];
  assert.equal(b1.status, 'mined');
  assert.match(b1.error, /sell approval failed/);
  await s.run();
  assert.equal(s.of('trade', W1).length, 1);
  assert.equal(s.of('approval', W1).length, 2);
  assert.equal(s.job().data.result.buys[0].error, null);
  assert.equal(s.job().data.result.buys[0].approval, 'mined');
});

test('an unconfirmed buy shows as unconfirmed (it may still land); resume resends its bytes, never a second buy', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'trade' && rec.from === W1 ? new SendError('No receipt yet; it may still land', { action: 'unconfirmed', hash, nonce: 2, maybeSent: true }) : null) });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  const b1 = s.job().data.result.buys[0];
  assert.equal(b1.status, 'unconfirmed');
  assert.match(b1.error, /may still land/);
  const step = s.job().steps['buy:w1'];
  assert.equal(step.status, 'signed');
  assert.ok(step.raw);
  s.fx.fail = null;
  await s.run();
  assert.equal(s.of('trade', W1).length, 1, 'no second buy was signed');
  assert.deepEqual(s.resends.map((r) => [r.address, r.raw, r.kind]), [[W1, step.raw, 'trade']]);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  assert.equal(s.job().data.result.buys[0].status, 'mined');
});

test('a launch mined but reverted says so, and no buy is sent', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'launch' ? new SendError('The transaction was mined but reverted.', { action: 'reverted', hash, nonce: 1, maybeSent: true }) : null) });
  await assert.rejects(s.run(), /mined but reverted; no token was created/);
  assert.deepEqual(s.trades(), []);
});

test('a buy wallet whose key no longer matches the plan address never buys', async () => {
  const s = await launchSetup({ keystore: keystore({ signers: { w1: new Wallet(`0x${'44'.repeat(32)}`) } }) });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  assert.equal(s.trades().length, 1);
  assert.equal(s.trades()[0].from, W2);
  assert.match(s.job().data.result.buys[0].error, /no longer has the address/);
});

test('a buy whose minimum output is 0 is never sent', async () => {
  const s = await launchSetup({ input: { buys: [{ walletId: 'w1', amount: '0.1' }] }, quoteOut: () => 0n });
  await assert.rejects(s.run(), /1 of 1 wallets/);
  assert.deepEqual(s.trades(), []);
  assert.match(s.job().data.result.buys[0].error, /minimum output of 0/);
});

// ---------------------------------------------------------------- 6. resume

test('6. resume after a crash with the launch step sent (raw present): resend, never a new launch; reconcile reads the predicted code', async () => {
  const verdicts = [];
  const s = await launchSetup({
    steps: { launch: { status: 'sent', raw: '0xLAUNCHRAW', hash: H(0x99), nonce: 3, kind: 'launch', from: DEV } },
    onResend: async (o, { landLaunch }) => {
      verdicts.push(await o.reconcile());
      const receipt = landLaunch(ONE);
      verdicts.push(await o.reconcile());
      return receipt;
    },
  });
  s.pf.state.launchFee = 9n; // a changed fee must not stop the resend: those bytes may be on the wire
  await s.run();
  assert.equal(s.resends.length, 1);
  assert.equal(s.resends[0].raw, '0xLAUNCHRAW');
  assert.equal(s.resends[0].hash, H(0x99));
  assert.equal(s.resends[0].address, DEV);
  assert.equal(s.of('launch').length, 0);
  assert.deepEqual(verdicts, ['absent', 'landed']);
  assert.equal(s.trades().length, 2);
  assert.equal(s.job().data.result.launch.token, s.token);
});

test('resume with the launch step signed (raw present) also resends the same bytes', async () => {
  const s = await launchSetup({
    steps: { launch: { status: 'signed', raw: '0xSIGNED', hash: H(0x98), nonce: 3, kind: 'launch', from: DEV } },
    onResend: async (o, { landLaunch }) => landLaunch(ONE),
  });
  await s.run();
  assert.deepEqual(s.resends.map((r) => r.raw), ['0xSIGNED']);
  assert.equal(s.of('launch').length, 0);
});

test('resume with the launch mined but not yet confirmed reads its receipt and checks it, then buys', async () => {
  const s = await launchSetup();
  const receipt = s.landLaunch(ONE);
  s.receipts[H(0x97)] = receipt;
  s.handle.update((j) => { j.steps.launch = { status: 'mined', raw: '0xM', hash: H(0x97), nonce: 3, kind: 'launch', from: DEV }; });
  await s.run();
  assert.equal(s.of('launch').length, 0);
  assert.equal(s.resends.length, 0);
  assert.equal(s.trades().length, 2);
});

test('resume with the launch already confirmed goes straight to the buys and skips mined ones', async () => {
  const s = await launchSetup();
  await s.run();
  const before = s.sends.length;
  s.handle.update((j) => { delete j.steps['buy:w2']; delete j.steps['approve:w2']; });
  await s.run();
  const added = s.sends.slice(before);
  assert.deepEqual(added.map((x) => [x.kind, x.from]), [['trade', W2], ['approval', W2]]);
  assert.equal(s.history.entries.length, 1, 'history is written once');
});

test('an unconfirmed launch fails the job saying it may still land, and no buy is sent', async () => {
  const s = await launchSetup({ fail: (rec, { hash }) => (rec.kind === 'launch' ? new SendError('no receipt', { action: 'unconfirmed', hash, nonce: 1, maybeSent: true }) : null) });
  await assert.rejects(s.run(), /may still land.*Resume/);
  assert.deepEqual(s.trades(), []);
  assert.equal(s.job().steps.launch.status, 'signed');
  assert.ok(s.job().steps.launch.raw);
});

test('a dropped launch step is terminal: nothing is re-signed and no buy is sent', async () => {
  const s = await launchSetup({ steps: { launch: { status: 'dropped', raw: '0xD', hash: H(0x96), nonce: 3, kind: 'launch', from: DEV } } });
  await assert.rejects(s.run(), /dropped/);
  assert.deepEqual(s.sends, []);
  assert.deepEqual(s.resends, []);
});

// ---------------------------------------------------------------- 7. dry run

test('7. dry run: one launch signed, no buys attempted, result.dryRun and a log saying buys need a real launch', async () => {
  const s = await launchSetup({ dryRun: true });
  await s.run();
  assert.deepEqual(s.sends.map((x) => x.kind), ['launch']);
  const r = s.job().data.result;
  assert.equal(r.dryRun, true);
  assert.equal(r.launch, null);
  assert.ok(s.job().log.some((l) => /buys run only after a real launch lands/.test(l.message)));
  assert.equal(s.history.entries.length, 0);
  assert.equal(s.job().steps.launch.raw, undefined);
});

// ---------------------------------------------------------------- 8. ERC-20 row with needsFactoryApproval

test('8. ERC-20 row needing the factory approval: approve(factory, firstBuy) lands first, then quote, cap, minOut, simulation, gas, persisted, then the launch', async () => {
  const s = await launchSetup(erc20);
  const { plan } = s;
  assert.equal(plan.needsFactoryApproval, true);
  assert.equal(plan.params.firstBuyMinOut, null);
  assert.equal(plan.gasLimit, null);
  await s.run();

  const [appr, launch] = s.sends;
  assert.equal(appr.kind, 'approval');
  assert.equal(appr.from, DEV);
  assert.equal(appr.priority, 0);
  assert.equal(appr.tx.to, getAddress(MONTRA));
  assert.equal(appr.tx.gasLimit, T.GAS.approve);
  assert.deepEqual(ERC20.decodeFunctionData('approve', appr.tx.data).map(String), [getAddress(ADDR.factory), ONE].map(String));

  assert.equal(launch.kind, 'launch');
  const out = s.pf.state.curve(ONE);
  const minOut = (out * 99n) / 100n;
  const p = FACTORY.decodeFunctionData('launch', launch.tx.data)[0];
  assert.equal(p.firstBuyAmount, ONE);
  assert.equal(p.firstBuyMinOut, minOut);
  assert.equal(launch.tx.gasLimit, GAS_LIMIT);
  assert.equal(launch.tx.value, BigInt(plan.value));
  // Persisted into the plan before signing, so a resume sends the same params.
  assert.equal(launch.plan.params.firstBuyMinOut, minOut.toString());
  assert.equal(launch.plan.gasLimit, GAS_LIMIT.toString());
  assert.equal(launch.plan.firstBuy.minOut, minOut.toString());
  assert.equal(launch.plan.firstBuy.expectedOut, out.toString());
  assert.equal(launch.tx.data, L.encodeLaunch(toBig(launch.plan.params)));
  // The quote probe and the exact simulation both ran after the approval and before the launch.
  const between = s.ctx.read.calls.slice(appr.readsBefore, launch.readsBefore);
  assert.ok(between.some(isProbe));
  assert.ok(between.some((c) => isSim(c) && FACTORY.decodeFunctionData('launch', c.params[0].data)[0].firstBuyMinOut === minOut));
  assert.ok(between.some((c) => c.method === 'eth_estimateGas'));
  assert.ok(between.some((c) => c.method === 'eth_getBalance' && getAddress(c.params[0]) === DEV));
  // ERC-20 buys: value 0.
  assert.equal(s.trades().length, 2);
  assert.ok(s.trades().every((t) => t.tx.value === 0n));
});

for (const [what, tweak, re] of [
  ['the first buy over the supply cap', (s) => { s.pf.state.curve = (x) => (x > 0n ? 2n * 10n ** 26n : 0n); }, /above the 10% cap/],
  ['the simulation returning another token', (s) => { s.pf.state.simToken = OTHER; }, /not the predicted/],
  ['the dev wallet short of HYPE for the gas', (s) => { s.pf.state.balance[DEV] = 1000n; }, /Fund the dev wallet/],
  ['the quote still failing after the approval', (s) => { s.fx.approvalTakes = false; }, /Could not quote the first buy/],
]) {
  test(`8. needsFactoryApproval with ${what}: stops with a plain message, and the launch is never signed`, async () => {
    const s = await launchSetup(erc20);
    tweak(s);
    await assert.rejects(s.run(), re);
    assert.deepEqual(s.sends.map((x) => x.kind), ['approval']);
    assert.equal(s.job().data.plan.params.firstBuyMinOut, null);
    assert.equal(s.job().data.plan.gasLimit, null);
  });
}

test('8. a resume after the finalized plan was persisted signs those persisted params, without re-quoting', async () => {
  const s = await launchSetup(erc20);
  const out = s.pf.state.curve(ONE);
  const minOut = (out * 99n) / 100n;
  s.pf.state.erc20[`${DEV}>${getAddress(ADDR.factory)}`] = ONE;
  s.handle.update((j) => {
    j.steps.approveFactory = { status: 'mined', hash: H(0x95), nonce: 1, kind: 'approval', from: DEV };
    j.data.plan.params.firstBuyMinOut = minOut.toString();
    j.data.plan.gasLimit = GAS_LIMIT.toString();
  });
  await s.run();
  assert.equal(s.of('approval', DEV).length, 0);
  assert.equal(s.ctx.read.calls.filter(isProbe).length, 0);
  const launch = s.of('launch')[0];
  assert.equal(FACTORY.decodeFunctionData('launch', launch.tx.data)[0].firstBuyMinOut, minOut);
});

test('8. dry run with needsFactoryApproval: only the approval is signed; the finalization and launch wait for a real launch', async () => {
  const s = await launchSetup({ ...erc20, dryRun: true });
  await s.run();
  assert.deepEqual(s.sends.map((x) => x.kind), ['approval']);
  assert.equal(s.ctx.read.calls.filter(isProbe).length, 0);
  assert.equal(s.job().data.result.dryRun, true);
  assert.ok(s.job().log.some((l) => /runs? at real launch time/.test(l.message)));
});

// ---------------------------------------------------------------- decision 2: toBig never defaults

test('toBig revives every LaunchParams bigint from the plan strings', () => {
  const p = toBig({ name: 'n', configId: 3, supply: '10', salt: H(1), firstBuyAmount: '2', firstBuyMinOut: '1', permit: { deadline: '0', v: 0, r: H(0), s: H(0) } });
  assert.equal(p.configId, 3n);
  assert.equal(p.supply, 10n);
  assert.equal(p.firstBuyAmount, 2n);
  assert.equal(p.firstBuyMinOut, 1n);
  assert.equal(p.permit.deadline, 0n);
  assert.equal(p.permit.v, 0);
});

for (const field of ['supply', 'firstBuyAmount', 'firstBuyMinOut', 'configId', 'permit.deadline']) {
  for (const value of [null, undefined]) {
    test(`toBig refuses a ${value} params.${field} instead of defaulting it to 0`, () => {
      const params = { name: 'n', configId: 3, supply: '10', salt: H(1), firstBuyAmount: '2', firstBuyMinOut: '1', permit: { deadline: '0', v: 0, r: H(0), s: H(0) } };
      if (field === 'permit.deadline') params.permit.deadline = value; else params[field] = value;
      assert.throws(() => toBig(params), { message: `plan field params.${field} is missing; run Preflight again` });
    });
  }
}

for (const [field, edit] of [
  ['params.supply', (p) => { p.params.supply = null; }],
  ['params.firstBuyMinOut', (p) => { p.params.firstBuyMinOut = null; }],
  ['gasLimit', (p) => { p.gasLimit = null; }],
  ['value', (p) => { delete p.value; }],
]) {
  test(`a plan with ${field} missing fails before anything is signed`, async () => {
    const s = await launchSetup({ editPlan: edit });
    await assert.rejects(s.run(), { message: `plan field ${field} is missing; run Preflight again` });
    assert.deepEqual(s.sends, []);
  });
}

// ---------------------------------------------------------------- decision 3: the dev wallet

test('a dev wallet that changed since preflight stops the job before anything is signed', async () => {
  // Another wallet in the dev role; a dev record whose address no longer matches the plan;
  // and a dev record that matches the plan but whose key signs for another address.
  for (const dev of [{ id: 'w1', address: W1, role: 'dev' }, { id: 'dev', address: W1, role: 'dev' }, { id: 'w1', address: DEV, role: 'dev' }]) {
    const s = await launchSetup({ keystore: keystore({ dev }) });
    await assert.rejects(s.run(), { message: 'The dev wallet changed since Preflight; run Preflight again.' });
    assert.deepEqual(s.sends, []);
  }
});

test('the dev wallet check ignores letter case', async () => {
  const s = await launchSetup({ editPlan: (p) => { p.dev.address = p.dev.address.toLowerCase(); } });
  await s.run();
  assert.equal(s.of('launch').length, 1);
});

// ---------------------------------------------------------------- I2. dead buys

// The stub sender's raw is a placeholder; a real signature of the same transaction, so the
// deadline can be read from the bytes themselves.
async function signedLike(rec, nonce) {
  const raw = await keys.w1.signTransaction({ type: 2, chainId: 99901, nonce, to: rec.tx.to, data: rec.tx.data, value: rec.tx.value ?? 0n, gasLimit: rec.tx.gasLimit, maxFeePerGas: 2n * BASE_FEE, maxPriorityFeePerGas: 0n });
  return { raw, hash: require('ethers').keccak256(raw) };
}
const unconfirmedW1 = (rec, { hash }) => (rec.kind === 'trade' && rec.from === W1 ? new SendError('No receipt yet; it may still land', { action: 'unconfirmed', hash, nonce: 2, maybeSent: true }) : null);

test('I2: every fresh buy records the deadline its bytes carry', async () => {
  const s = await launchSetup();
  await s.run();
  for (const [id, addr] of [['w1', W1], ['w2', W2]]) {
    assert.equal(s.job().steps[`buy:${id}`].deadline, Number(swapOf(s.of('trade', addr)[0]).deadline));
  }
});

test('I2: a resumed buy left signed past its deadline, with no receipt, is marked expired after two checks 15 s apart, re-priced and bought once', async () => {
  const s = await launchSetup({ fail: unconfirmedW1 });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  const first = s.of('trade', W1)[0];
  const real = await signedLike(first, 2);
  s.handle.update((j) => { Object.assign(j.steps['buy:w1'], real); });
  const deadline = s.job().steps['buy:w1'].deadline;
  assert.equal(deadline, Number(swapOf(first).deadline));
  s.chain.ts = deadline + 1;
  const before = s.chain.ts;
  s.fx.fail = null;
  await s.run();
  assert.deepEqual(s.resends, [], 'the dead bytes are never resent');
  const w1 = s.of('trade', W1);
  assert.equal(w1.length, 2);
  assert.ok(w1[1].at - before >= 15, 'bought only after a second check 15 s later');
  assert.ok(Number(swapOf(w1[1]).deadline) > deadline);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  assert.notEqual(s.job().steps['buy:w1'].hash, real.hash);
  assert.equal(s.job().data.result.buys[0].status, 'mined');
});

test('I2: a resumed buy still before its deadline is resent as it is', async () => {
  const s = await launchSetup({ fail: unconfirmedW1 });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  const real = await signedLike(s.of('trade', W1)[0], 2);
  s.handle.update((j) => { Object.assign(j.steps['buy:w1'], real); });
  s.chain.ts = s.job().steps['buy:w1'].deadline;
  s.fx.fail = null;
  await s.run();
  assert.deepEqual(s.resends.map((r) => r.raw), [real.raw]);
  assert.equal(s.of('trade', W1).length, 1);
});

// W1's unconfirmed buy, given real signed bytes so its deadline can be read from them. Its resend
// is answered Expired; with `late` the chain's time has passed the deadline by then, so the
// latest block read next is past it. `also(r)` runs first (a receipt that shows, say).
async function expiredResend(o = {}, { late = true, also = () => {} } = {}) {
  const s = await launchSetup({ fail: unconfirmedW1, ...o });
  await assert.rejects(s.run(), /1 of 2 wallets/);
  const real = await signedLike(s.of('trade', W1)[0], 2);
  s.handle.update((j) => { Object.assign(j.steps['buy:w1'], real); });
  const old = s.job().steps['buy:w1'];
  s.fx.fail = null;
  s.fx.onResend = (r, { chain }) => {
    if (late) chain.ts = old.deadline + 1;
    also(r);
    throw refusal('Expired', { hash: r.hash, maybeSent: true });
  };
  return { s, old };
}

test('I2: an Expired answer to a resent buy, with no receipt, is re-quoted and bought once', async () => {
  const { s, old } = await expiredResend();
  await s.run();
  assert.equal(s.resends.length, 1);
  const w1 = s.of('trade', W1);
  assert.equal(w1.length, 2);
  assert.equal(s.job().steps['buy:w1'].status, 'mined');
  assert.notEqual(s.job().steps['buy:w1'].hash, old.hash);
  assert.equal(s.job().data.result.buys[0].status, 'mined');
});

test('I2: an Expired answer to a resent buy whose hash has a receipt is never re-bought', async () => {
  let s;
  ({ s } = await expiredResend({}, { also: (r) => { s.receipts[r.hash] = ok(99); } }));
  await s.run().catch(() => {});
  assert.equal(s.of('trade', W1).length, 1, 'no second buy');
});

test('an Expired answer to a resent buy while the read node shows its nonce used is never re-bought', async () => {
  const { s, old } = await expiredResend({ countAt: () => '0x9' });
  await assert.rejects(s.run(), /1 of 1 wallets/);
  assert.equal(s.resends.length, 1);
  assert.equal(s.of('trade', W1).length, 1, 'no second buy');
  assert.equal(s.job().steps['buy:w1'].hash, old.hash);
  assert.notEqual(s.job().steps['buy:w1'].status, 'expired');
});

test('an Expired answer to a resent buy while the latest block is not past its deadline is never re-bought', async () => {
  // A lagging read node: its latest block may predate the block the buy landed in.
  const { s, old } = await expiredResend({}, { late: false });
  assert.ok(s.chain.ts <= old.deadline);
  await assert.rejects(s.run(), /1 of 1 wallets/);
  assert.equal(s.resends.length, 1);
  assert.equal(s.of('trade', W1).length, 1, 'no second buy');
  assert.equal(s.job().steps['buy:w1'].hash, old.hash);
  assert.notEqual(s.job().steps['buy:w1'].status, 'expired');
});
