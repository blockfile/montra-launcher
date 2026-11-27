'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-sell-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for sell';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { keystoreFor } = require('../wallets/keystore');
const { createJobStore } = require('../jobs/store');
const { createRunner } = require('../jobs/runner');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');
const { withServer } = require('../../test/helpers/server');
const { ERC20, HYPE } = require('../montra/abi');
const T = require('../montra/trade');

const ks = keystoreFor('default');
if (!ks.list().some((w) => w.role === 'dev')) ks.generate(1, { role: 'dev' });
ks.generate(2, { role: 'bundle' });
const [B1, B2] = ks.bundleWallets();
const DEV = ks.devWallet();

const TOKEN = '0x00000000000000000000000000000000000000a1';
const NOCODE = '0x00000000000000000000000000000000000000b2';
const KEY = { currency0: HYPE, currency1: TOKEN, fee: 0x800000, tickSpacing: 200, hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' };
const realView = T.tokenView;
test.before(() => { T.tokenView = async (rpc, lens, token) => { if (token.toLowerCase() !== TOKEN) throw new Error('not a Montra token'); return { key: KEY, quoteIsCurrency0: true, quote: HYPE }; }; });
test.after(() => { T.tokenView = realView; });

const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body, headers = H) => fetch(`${base}${p}`, { method: 'POST', headers, body: JSON.stringify(body) });
const until = async (fn) => { for (let i = 0; i < 100; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };

const OPEN = { ok: true, sends: { enabled: true, reason: null, retryAfter: null }, route: 'direct', reason: null };

function makeCtx({ dryRun = true, count = 0, health = OPEN } = {}) {
  const clock = () => 1_000_000_000_000;
  const jobs = createJobStore({ dir: fs.mkdtempSync(path.join(dir, 'jobs-')), now: clock });
  const sends = [];
  return {
    sends,
    config: { dryRun, chainId: 99901, apiKey: 'k', maxWallets: 25, defaultSlippageBps: 300 },
    now: clock,
    rpcHealth: async () => health,
    jobs,
    runner: createRunner({ store: jobs, now: clock }),
    montra: { addresses: async () => ({ router: '0x00000000000000000000000000000000000000d1', lens: '0x00000000000000000000000000000000000000d2' }) },
    read: fakeRpc({
      eth_getCode: ([a]) => (a.toLowerCase() === NOCODE ? '0x' : '0x6001'),
      eth_getTransactionReceipt: () => null,
      eth_getTransactionByHash: () => null,
      // The pending-send guard reads the latest block first, then each count pinned to it.
      eth_getBlockByNumber: () => ({ number: '0x10', timestamp: '0x5f5e100', baseFeePerGas: '0x5' }),
      eth_getTransactionCount: () => `0x${count.toString(16)}`,
      eth_call: ethCallHandler({ [TOKEN]: { iface: ERC20, fns: { balanceOf: () => [0n], allowance: () => [0n] } } }),
    }),
    sender: { send: async (o) => { sends.push(o.wallet.address); return {}; }, resend: async () => ({}) },
  };
}
const body = (over = {}) => ({ token: TOKEN, walletIds: [B1.id], pct: 50, ...over });

test('POST /sell needs the API key', async () => {
  await withServer(makeCtx(), async (base) => {
    assert.equal((await post(base, '/api/sell', body(), { 'content-type': 'application/json' })).status, 401);
  });
});

test('a bad token, unknown or duplicate wallet, bad pct, recipient or slippage is a 400', async () => {
  await withServer(makeCtx(), async (base) => {
    for (const bad of [
      { token: 'nope' }, { token: NOCODE }, { token: '0x00000000000000000000000000000000000000c3' },
      { walletIds: [] }, { walletIds: ['nope'] }, { walletIds: [B1.id, B1.id] },
      { pct: 0 }, { pct: 101 }, { pct: 12.5 }, { pct: '50' },
      { recipient: 'elsewhere' }, { slippageBps: -1 }, { slippageBps: 5001 }, { slippageBps: 1.5 },
    ]) {
      const r = await post(base, '/api/sell', body(bad));
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
  });
});

test('sell starts a job, defaults recipient dev and the slippage, and GET never shows raw', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/sell', body({ walletIds: [DEV.id, B1.id], pct: 100 }));
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.equal(job.type, 'sell');
    assert.equal(job.data.recipient, 'dev');
    assert.equal(job.data.slippageBps, 300);
    assert.equal(job.data.dryRun, true);
    await until(() => ctx.jobs.get('default', job.id).status !== 'running');
    const got = await (await fetch(`${base}/api/sell/${job.id}`)).text();
    assert.equal(got.includes('"raw"'), false);
    assert.equal(JSON.parse(got).job.id, job.id);
    assert.equal((await fetch(`${base}/api/sell/missing`)).status, 404);
  });
});

test('stop is 200 and an unknown job is 404', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const job = ctx.jobs.create('default', 'sell', { token: TOKEN, walletIds: [B1.id], pct: 5, recipient: 'dev', slippageBps: 100 });
    assert.equal((await post(base, `/api/sell/${job.id}/stop`, {})).status, 200);
    assert.equal((await post(base, '/api/sell/missing/stop', {})).status, 404);
  });
});

test('resume refuses a dry-run job on a live server with 409', async () => {
  const ctx = makeCtx({ dryRun: false });
  await withServer(ctx, async (base) => {
    const job = ctx.jobs.create('default', 'sell', { token: TOKEN, walletIds: [B1.id], pct: 5, recipient: 'dev', slippageBps: 100, dryRun: true });
    const r = await post(base, `/api/sell/${job.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /DRY_RUN/);
  });
});

test('a new sell is refused (409) while an earlier sell from the same wallet may still land', async () => {
  const ctx = makeCtx({ count: 5 });
  const old = ctx.jobs.create('default', 'sell', { token: TOKEN, walletIds: [B1.id], pct: 5, recipient: 'dev', slippageBps: 100, dryRun: true });
  ctx.jobs.update('default', old.id, (j) => { j.status = 'failed'; j.steps = { [`sell:${B1.id}`]: { status: 'sent', raw: '0xOLD', hash: '0xold', nonce: 5, kind: 'trade', from: B1.address } }; });
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/sell', body());
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /may still land or has not been recorded/);
    assert.equal(ctx.jobs.list('default', { type: 'sell' }).length, 1);
    // a different wallet is not blocked
    assert.equal((await post(base, '/api/sell', body({ walletIds: [B2.id] }))).status, 200);
  });
});

test('sell start and resume are refused 409 while Montra is not accepting sends, and nothing is sent', async () => {
  for (const health of [
    { ok: true, sends: { enabled: false, reason: 'off', retryAfter: null }, route: null, reason: 'off' },
    { ok: true, sends: { enabled: true, reason: 'budget-spent', retryAfter: 60 }, route: null, reason: 'budget-spent' },
    { ok: false, sends: null, route: null, reason: 'fetch failed' },
  ]) {
    const ctx = makeCtx({ health });
    const old = ctx.jobs.create('default', 'sell', { token: TOKEN, walletIds: [B1.id], pct: 5, recipient: 'dev', slippageBps: 100, dryRun: true });
    ctx.jobs.update('default', old.id, (j) => { j.status = 'failed'; });
    await withServer(ctx, async (base) => {
      for (const r of [await post(base, '/api/sell', body()), await post(base, `/api/sell/${old.id}/resume`, {})]) {
        assert.equal(r.status, 409, JSON.stringify(health));
        assert.match((await r.json()).error, /not accepting sends/);
      }
      assert.deepEqual(ctx.sends, []);
      assert.equal(ctx.jobs.get('default', old.id).status, 'failed');
      assert.equal(ctx.jobs.list('default', { type: 'sell' }).length, 1);
    });
  }
});
