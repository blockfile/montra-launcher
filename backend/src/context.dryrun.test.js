'use strict';
// DRY_RUN end to end: the real createContext (DRY_RUN left at its default) over a fake fetch,
// then fund, sweep, launch and sell through the real routes, jobs and sender. Whatever path a
// job takes, eth_sendRawTransaction never reaches the wire, and no step keeps a raw.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-dryrun-e2e-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for the dry-run e2e';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { getAddress, encodeBytes32String, decodeBytes32String, toQuantity } = require('ethers');
const { loadConfig } = require('./config');
const { createContext } = require('./context');
const { keystoreFor } = require('./wallets/keystore');
const { RpcError } = require('./rpc/client');
const { REGISTRY: REGISTRY_ABI, FACTORY, QUOTE_REGISTRY, LENS, ROUTER, ERC20, HYPE } = require('./montra/abi');
const { withServer } = require('../test/helpers/server');
const { makePreflightCtx, ADDR, MODS, REGISTRY, BASE_SUPPLY } = require('../test/helpers/preflightCtx');

const SEND_URL = 'https://rpc.dryrun-e2e.invalid';
const API_URL = 'https://api.dryrun-e2e.invalid';
const TOKEN = getAddress('0x00000000000000000000000000000000000000a1');
const SEND_METHODS = ['eth_sendRawTransaction', 'eth_sendTransaction'];

const ks = keystoreFor('default');
if (!ks.list().some((w) => w.role === 'dev')) ks.generate(1, { role: 'dev' });
ks.generate(2, { role: 'bundle' });
const [B1, B2] = ks.bundleWallets();

// A tuple with every field zero, then the named ones set.
function tupleOf(param, set = {}) {
  const zero = (p) => (p.baseType === 'tuple' ? p.components.map(zero) : p.baseType === 'array' ? [] : p.baseType === 'bool' ? false : p.baseType === 'address' ? HYPE : p.baseType === 'string' ? '' : p.baseType.startsWith('bytes') ? `0x${'00'.repeat(Number(p.type.slice(5)) || 0)}` : 0n);
  const out = zero(param);
  param.components.forEach((c, i) => { if (c.name in set) out[i] = set[c.name]; });
  return out;
}

// The chain: preflightCtx's (factory, balances, code, block) plus the registry, the menu, the
// quote registry, the lens, the router and a launched token for the sell. Answers JSON-RPC.
function fakeChain() {
  const pf = makePreflightCtx();
  pf.state.code[TOKEN] = '0x6080';
  const config0 = tupleOf(FACTORY.getFunction('getConfig').outputs[0], {
    moduleSetId: 0n, quote: HYPE, baseSupply: BASE_SUPPLY, tickSpacing: 200n, totalFeePips: 10000n, enabled: true, exists: true,
  });
  const view = tupleOf(LENS.getFunction('tokenView').outputs[0], {
    key: [HYPE, TOKEN, 0x800000n, 200n, MODS.hook],
  });
  const cfgParam = LENS.getFunction('tokenView').outputs[0].components.find((c) => c.name === 'config');
  view[LENS.getFunction('tokenView').outputs[0].components.indexOf(cfgParam)] = tupleOf(cfgParam, { exists: true, quoteIsCurrency0: true });
  const quoteOut = ROUTER.getFunction('quoteExactIn').outputs.map((o, i) => (i === 0 ? 5000n : o.baseType === 'bool' ? false : 0n));
  const local = {
    [REGISTRY]: { iface: REGISTRY_ABI, fns: {
      get: ([name]) => [ADDR[decodeBytes32String(name)]],
      hooks: () => [ADDR.hooks],
      isKnownHook: ([h]) => [getAddress(h) === MODS.hook],
    } },
    [ADDR.factory]: { iface: FACTORY, fns: { configCount: () => [1n], getConfig: () => [config0] } },
    [ADDR.quoteRegistry]: { iface: QUOTE_REGISTRY, fns: {
      count: () => [1n],
      at: () => [HYPE],
      get: () => [[true, true, 18, 200, 'HYPE']],
    } },
    [ADDR.lens]: { iface: LENS, fns: { tokenView: () => [view] } },
    [ADDR.router]: { iface: ROUTER, fns: { quoteExactIn: () => quoteOut } },
    [TOKEN]: { iface: ERC20, fns: { balanceOf: () => [1000n], allowance: () => [0n] } },
  };
  const byAddr = new Map(Object.entries(local).map(([a, c]) => [getAddress(a), c]));
  const methods = [];
  async function handle(method, params) {
    methods.push(method);
    if (SEND_METHODS.includes(method)) throw new RpcError({ code: -32000, message: `${method} reached the wire` });
    if (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash') return null;
    if (method === 'eth_chainId') return toQuantity(99901);
    if (method === 'eth_call') {
      const c = byAddr.get(getAddress(params[0].to));
      if (c) {
        const parsed = c.iface.parseTransaction({ data: params[0].data });
        const fn = parsed && c.fns[parsed.name];
        if (fn) return c.iface.encodeFunctionResult(parsed.name, fn(parsed.args));
      }
    }
    return pf.read.call(method, params);
  }
  return { handle, methods };
}

function fakeFetch(chain) {
  const seen = [];
  const reply = (status, json) => ({ status, ok: status < 400, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) });
  async function one(req) {
    try {
      return { jsonrpc: '2.0', id: req.id, result: await chain.handle(req.method, req.params) };
    } catch (err) {
      return { jsonrpc: '2.0', id: req.id, error: { code: err.code ?? -32603, message: err.message, data: err.data } };
    }
  }
  async function fetchImpl(url, init = {}) {
    const u = String(url);
    seen.push({ url: u, body: typeof init.body === 'string' ? init.body : '' });
    if (u === `${SEND_URL}/health`) return reply(200, { ok: true, chainId: 99901, sends: { enabled: true, reason: null, retryAfter: null, route: 'direct' } });
    if (u === `${API_URL}/api/metadata`) return reply(200, { uri: 'ipfs://doc' });
    if (u === SEND_URL) {
      const body = JSON.parse(init.body);
      return reply(200, Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body));
    }
    throw new Error(`fakeFetch: no route for ${u}`);
  }
  fetchImpl.seen = seen;
  return fetchImpl;
}

const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body) => fetch(`${base}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
const until = async (fn) => { for (let i = 0; i < 300; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };

test('DRY_RUN by default: fund, sweep, launch and sell run end to end, and nothing ever reaches eth_sendRawTransaction', async () => {
  const config = loadConfig({ SEND_RPC_URL: SEND_URL, MONTRA_API_URL: API_URL, DATA_DIR: dir, JOBS_DIR: path.join(dir, 'jobs'), MONTRA_REGISTRY: REGISTRY });
  assert.equal(config.dryRun, true, 'DRY_RUN defaults to true');
  const chain = fakeChain();
  const fetchImpl = fakeFetch(chain);
  const ctx = createContext({ config, fetchImpl });
  const done = (id) => until(() => !['running', 'created'].includes(ctx.jobs.get('default', id).status));

  await withServer(ctx, async (base) => {
    // Fund: HYPE from the dev wallet to two bundle wallets.
    const fund = await post(base, '/api/transfer/fund', { targets: [{ walletId: B1.id, hype: '0.05' }, { walletId: B2.id, hype: '0.05' }] });
    assert.equal(fund.status, 200, await fund.clone().text());
    const fundId = (await fund.json()).job.id;
    await done(fundId);

    // Sweep: the bundle wallets' HYPE (and the token) back to the dev wallet.
    const sweep = await post(base, '/api/transfer/sweep', { walletIds: [B1.id, B2.id], token: TOKEN });
    assert.equal(sweep.status, 200, await sweep.clone().text());
    const sweepId = (await sweep.json()).job.id;
    await done(sweepId);

    // Launch: Preflight, then LAUNCH + BUY.
    const pre = await post(base, '/api/launch/preflight', {
      name: 'Test', symbol: 'TST', description: '', socials: {}, logoURI: 'ipfs://logo', supplyTokens: '',
      quote: HYPE, tierPct: 1, windowSec: 0, feeRoute: { kind: 'dev' }, firstBuy: '1',
      buys: [{ walletId: B1.id, amount: '0.1' }, { walletId: B2.id, amount: '0.2' }], slippageBps: 100, approveAfterBuy: true,
    });
    const preBody = await pre.json();
    assert.equal(pre.status, 200, JSON.stringify(preBody.plan && preBody.plan.errors));
    const launch = await post(base, '/api/launch', { planId: preBody.planId, confirm: true });
    assert.equal(launch.status, 200, await launch.clone().text());
    const launchId = (await launch.json()).job.id;
    await done(launchId);

    // Sell: half of each bundle wallet's tokens, with the approval it needs first.
    const sell = await post(base, '/api/sell', { token: TOKEN, walletIds: [B1.id, B2.id], pct: 50 });
    assert.equal(sell.status, 200, await sell.clone().text());
    const sellId = (await sell.json()).job.id;
    await done(sellId);

    for (const [id, kinds] of [[fundId, ['transfer']], [sweepId, ['transfer']], [launchId, ['launch']], [sellId, ['approval', 'trade']]]) {
      const job = ctx.jobs.get('default', id);
      assert.equal(job.status, 'done', `${job.type}: ${job.error}`);
      assert.equal(job.data.dryRun, true);
      const steps = Object.values(job.steps);
      assert.ok(steps.length > 0, `${job.type} signed something`);
      for (const s of steps) {
        assert.equal(s.status, 'signed', `${job.type} ${s.kind}`);
        assert.equal(s.dryRun, true);
        assert.equal('raw' in s, false, 'a dry-run step never keeps broadcastable bytes');
      }
      assert.deepEqual([...new Set(steps.map((s) => s.kind))].sort(), [...kinds].sort(), job.type);
    }
    assert.equal(ctx.jobs.get('default', launchId).data.result.dryRun, true);
  });

  // The fetch saw the whole run (health, reads, the metadata upload), and never a send.
  const bodies = fetchImpl.seen.map((s) => s.body).join('\n');
  for (const m of SEND_METHODS) {
    assert.equal(bodies.includes(m), false, `${m} reached the fake fetch`);
    assert.equal(chain.methods.includes(m), false);
  }
  assert.ok(fetchImpl.seen.some((s) => s.url === `${SEND_URL}/health`));
  assert.ok(fetchImpl.seen.some((s) => s.url === `${API_URL}/api/metadata`));
  for (const m of ['eth_call', 'eth_getBlockByNumber', 'eth_getTransactionCount']) assert.ok(chain.methods.includes(m), m);
});

test('the dry-run wiring holds even if the sender were told to send: the send RPC itself refuses', async () => {
  const config = loadConfig({ SEND_RPC_URL: SEND_URL, MONTRA_API_URL: API_URL, DATA_DIR: dir, JOBS_DIR: path.join(dir, 'jobs2'), MONTRA_REGISTRY: REGISTRY });
  const fetchImpl = fakeFetch(fakeChain());
  const ctx = createContext({ config, fetchImpl });
  await assert.rejects(ctx.sendRpc.call('eth_sendRawTransaction', ['0x02']), /DRY_RUN/);
  await assert.rejects(ctx.read.call('eth_sendRawTransaction', ['0x02']), /read-only/);
  assert.equal(fetchImpl.seen.length, 0);
});
