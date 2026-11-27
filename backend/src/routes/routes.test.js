'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-routes-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for routes';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { createApp } = require('../../server');
const { keystoreFor } = require('../wallets/keystore');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

async function withServer(ctx, fn) {
  const app = createApp(ctx);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

const ZERO = '0x0000000000000000000000000000000000000000';
const Q2 = '0x00000000000000000000000000000000000000c2';
const row = (over) => ({ id: 0, quote: ZERO, tierPct: 1, window: null, enabled: true, exists: true, wellFormed: true, ...over });

const fakeCtx = (over = {}) => ({
  config: { dryRun: true, chainId: 99901, montraRegistry: '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7', sendRpcUrl: 'https://rpc.montramarkets.xyz', apiKey: 'k', maxWallets: 25, ...(over.config || {}) },
  montra: {
    addresses: async () => ({ factory: '0x0000000000000000000000000000000000000f01' }),
    menu: async () => [row({})],
    quotes: async () => [{ address: ZERO, symbol: 'HYPE', decimals: 18, native: true }],
  },
  read: fakeRpc({ eth_getBalance: () => '0xde0b6b3a7640000', eth_getCode: () => '0x' }),
  rpcHealth: async () => ({ ok: true, sends: { enabled: true }, route: 'direct', reason: null }),
  ...over,
  ...(over.config ? { config: { dryRun: true, chainId: 99901, montraRegistry: '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7', sendRpcUrl: 'https://rpc.montramarkets.xyz', apiKey: 'k', maxWallets: 25, ...over.config } } : {}),
});

const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body, headers = H) => fetch(`${base}${p}`, { method: 'POST', headers, body: JSON.stringify(body) });
const keyFor = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;

test('health reports dry run, chain, addresses and RPC health', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await (await fetch(`${base}/api/health`)).json();
    assert.equal(r.dryRun, true);
    assert.equal(r.chainId, 99901);
    assert.equal(r.addresses.factory, '0x0000000000000000000000000000000000000f01');
    assert.equal(r.rpc.route, 'direct');
    assert.equal(r.rpc.sends.enabled, true);
  });
});

test('menu lists quotes, tiers and windows', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await (await fetch(`${base}/api/montra/menu`)).json();
    assert.deepEqual(r.tiers, [1]);
    assert.deepEqual(r.windows, [0]);
    assert.equal(r.quotes[0].symbol, 'HYPE');
  });
});

test('menu hides rows that are missing, disabled or malformed, in tiers, windows and rows', async () => {
  const menu = async () => [
    row({ id: 0, tierPct: 1 }),
    row({ id: 1, tierPct: 2, window: { startPips: 5, seconds: 30 } }),
    row({ id: 2, tierPct: 3, enabled: false }),
    row({ id: 3, tierPct: 5, exists: false }),
    row({ id: 4, tierPct: 10, wellFormed: false, window: { startPips: 0, seconds: 99 } }),
  ];
  await withServer(fakeCtx({ montra: { ...fakeCtx().montra, menu } }), async (base) => {
    const r = await (await fetch(`${base}/api/montra/menu`)).json();
    assert.deepEqual(r.tiers, [1, 2]);
    assert.deepEqual(r.windows, [0, 30]);
    assert.deepEqual(r.rows.map((x) => x.id), [0, 1]);
  });
});

test('mutating wallet routes need the API key', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await post(base, '/api/wallets/generate', { count: 1, role: 'bundle' }, { 'content-type': 'application/json' });
    assert.equal(r.status, 401);
  });
});

test('every mutating wallet route is refused without the key', async () => {
  await withServer(fakeCtx(), async (base) => {
    const bare = { 'content-type': 'application/json' };
    for (const [m, p] of [['POST', '/generate'], ['POST', '/import'], ['POST', '/export'], ['POST', '/backup'], ['DELETE', '/x']]) {
      const r = await fetch(`${base}/api/wallets${p}`, { method: m, headers: bare, body: m === 'POST' ? '{}' : undefined });
      assert.equal(r.status, 401, `${m} ${p}`);
    }
  });
});

test('generate: bundle works, a dev wallet works once, other roles are a 400', async () => {
  await withServer(fakeCtx(), async (base) => {
    let r = await post(base, '/api/wallets/generate', { count: 2, role: 'bundle' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).length, 2);
    r = await post(base, '/api/wallets/generate', { count: 1, role: 'dev' });
    assert.equal(r.status, 200);
    r = await post(base, '/api/wallets/generate', { count: 1, role: 'dev' });
    assert.equal(r.status, 400); // a second dev
    for (const role of ['v2dev', 'admin', 42]) {
      r = await post(base, '/api/wallets/generate', { count: 1, role });
      assert.equal(r.status, 400, String(role));
      assert.match((await r.json()).error, /role/);
    }
    r = await post(base, '/api/wallets/generate', { count: 0 });
    assert.equal(r.status, 400);
  });
});

test('generate past maxWallets is refused before anything is written', async () => {
  const ks = keystoreFor('default');
  const have = ks.walletsWithRole('bundle').length;
  const total = ks.list().length;
  await withServer(fakeCtx({ config: { maxWallets: have + 1 } }), async (base) => {
    const r = await post(base, '/api/wallets/generate', { count: 2, role: 'bundle' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /at most/);
    assert.equal(ks.list().length, total);
    const ok = await post(base, '/api/wallets/generate', { count: 1, role: 'bundle' });
    assert.equal(ok.status, 200);
    ks.remove((await ok.json())[0].id);
  });
});

test('GET /wallets: dev + wallets, decimal-string balances, no key material', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await fetch(`${base}/api/wallets?quote=${ZERO}`, { headers: H });
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.doesNotMatch(text, /ciphertext|privateKey|"iv"|"tag"/);
    const body = JSON.parse(text);
    assert.equal(body.dev.role, 'dev');
    assert.equal(body.dev.hype, '1000000000000000000');
    assert.ok(body.wallets.length >= 2);
    for (const w of body.wallets) {
      assert.deepEqual(Object.keys(w).sort(), ['address', 'hype', 'id', 'label', 'quote', 'role']);
      assert.equal(typeof w.hype, 'string');
    }
  });
});

test('GET /wallets ignores a quote that is not on the menu', async () => {
  await withServer(fakeCtx(), async (base) => {
    const body = await (await fetch(`${base}/api/wallets?quote=${Q2}`, { headers: H })).json();
    assert.equal('quote' in body.wallets[0], false);
  });
});

test('import: refuses an address with code, including a 7702 delegation, and a bad role', async () => {
  const ks = keystoreFor('default');
  const n = ks.list().length;
  const read = fakeRpc({ eth_getCode: () => `0xef0100${'ab'.repeat(20)}` });
  await withServer(fakeCtx({ read }), async (base) => {
    let r = await post(base, '/api/wallets/import', { privateKeys: [keyFor(777)], role: 'bundle' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /code|delegat/i);
    r = await post(base, '/api/wallets/import', { privateKeys: [keyFor(778)], role: 'nope' });
    assert.equal(r.status, 400);
    assert.equal(ks.list().length, n);
  });
  const clean = fakeRpc({ eth_getCode: () => '0x' });
  await withServer(fakeCtx({ read: clean }), async (base) => {
    const r = await post(base, '/api/wallets/import', { privateKeys: `${keyFor(779)} ${keyFor(780)}`, role: 'bundle' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).length, 2);
  });
});

test('delete, export and backup', async () => {
  await withServer(fakeCtx(), async (base) => {
    const ks = keystoreFor('default');
    const [w] = ks.list().filter((x) => x.role === 'bundle');
    const warn = console.warn; console.warn = () => {};
    try {
      let r = await post(base, '/api/wallets/export', { id: w.id });
      assert.equal(r.status, 400); // confirm missing
      r = await post(base, '/api/wallets/export', { id: w.id, confirm: true });
      assert.equal(r.status, 200);
      r = await post(base, '/api/wallets/backup', { confirm: true, role: 'v2dev' });
      assert.equal(r.status, 400);
      r = await post(base, '/api/wallets/backup', { confirm: true });
      assert.equal(r.status, 200);
      assert.match((await r.json()).note, /Every wallet/);
    } finally { console.warn = warn; }
    let r = await fetch(`${base}/api/wallets/${w.id}`, { method: 'DELETE', headers: H });
    assert.equal(r.status, 200);
    r = await fetch(`${base}/api/wallets/${w.id}`, { method: 'DELETE', headers: H });
    assert.equal(r.status, 400);
  });
});

test('the error handler uses err.status and carries revert', async () => {
  const montra = { ...fakeCtx().montra, menu: async () => { const e = new Error('conflict'); e.status = 409; e.revert = { name: 'Boom' }; throw e; } };
  await withServer(fakeCtx({ montra }), async (base) => {
    const r = await fetch(`${base}/api/montra/menu`);
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: 'conflict', revert: 'Boom' });
  });
  const montra2 = { ...fakeCtx().montra, menu: async () => { throw new Error('kaput'); } };
  await withServer(fakeCtx({ montra: montra2 }), async (base) => {
    assert.equal((await fetch(`${base}/api/montra/menu`)).status, 500);
  });
});

test('unknown /api path is a JSON 404 and bigints serialise as strings', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await fetch(`${base}/api/nope`);
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'not found' });
  });
  const quotes = async () => [{ address: ZERO, symbol: 'HYPE', decimals: 18, native: true, min: 5n }];
  await withServer(fakeCtx({ montra: { ...fakeCtx().montra, quotes } }), async (base) => {
    const r = await (await fetch(`${base}/api/montra/menu`)).json();
    assert.equal(r.quotes[0].min, '5');
  });
});
