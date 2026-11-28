'use strict';
// The wallet routes work in one scope per request: launch (dev + bundle) or
// transfer (source + dest). The point is isolation: a request never sees, counts
// or exports the other scope's wallets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-wallet-scope-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for wallet scope';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { keystoreFor } = require('../wallets/keystore');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { withServer } = require('../../test/helpers/server');

const ZERO = '0x0000000000000000000000000000000000000000';
const ctxWith = (maxWallets = 25) => ({
  config: { dryRun: true, chainId: 99901, montraRegistry: '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7', sendRpcUrl: 'https://rpc.montramarkets.xyz', apiKey: 'k', maxWallets },
  montra: {
    addresses: async () => ({ factory: '0x0000000000000000000000000000000000000f01' }),
    menu: async () => [],
    quotes: async () => [{ address: ZERO, symbol: 'HYPE', decimals: 18, native: true }],
  },
  read: fakeRpc({ eth_getBalance: () => '0xde0b6b3a7640000', eth_getCode: () => '0x' }),
  rpcHealth: async () => ({ ok: true, sends: { enabled: true }, route: 'direct', reason: null }),
});
const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body) => fetch(`${base}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
const get = (base, p) => fetch(`${base}${p}`, { headers: H });

function reset() {
  const ks = keystoreFor('default');
  for (const w of ks.list()) ks.remove(w.id);
  return ks;
}
function seed() {
  const ks = reset();
  ks.generate(1, { role: 'dev' });
  ks.generate(2, { role: 'bundle' });
  ks.generate(1, { role: 'source' });
  ks.generate(3, { role: 'dest' });
  return ks;
}
const ids = (ks, role) => ks.walletsWithRole(role).map((w) => w.id).sort();

test('GET /wallets is scoped: no scope = launch, transfer = source + dest, junk = 400', async () => {
  const ks = seed();
  await withServer(ctxWith(), async (base) => {
    const launch = await (await get(base, '/api/wallets')).json();
    assert.equal(launch.dev.id, ids(ks, 'dev')[0]);
    assert.deepEqual(launch.wallets.map((w) => w.id).sort(), ids(ks, 'bundle'));
    assert.ok(launch.wallets.every((w) => w.role === 'bundle'));

    const explicit = await (await get(base, '/api/wallets?scope=launch')).json();
    assert.deepEqual(explicit, launch);

    const transfer = await (await get(base, '/api/wallets?scope=transfer')).json();
    assert.equal(transfer.dev.id, ids(ks, 'source')[0]);
    assert.equal(transfer.dev.role, 'source');
    assert.deepEqual(transfer.wallets.map((w) => w.id).sort(), ids(ks, 'dest'));

    const bad = await get(base, '/api/wallets?scope=nope');
    assert.equal(bad.status, 400);
  });
});

test("GET /wallets reads balances for the scope's wallets only", async () => {
  const ks = seed();
  const asked = [];
  const ctx = ctxWith();
  const inner = ctx.read;
  ctx.read = new Proxy(inner, {
    get(t, p) {
      const v = t[p];
      if (typeof v !== 'function') return v;
      return (...a) => {
        asked.push(JSON.stringify(a));
        return v.apply(t, a);
      };
    },
  });
  await withServer(ctx, async (base) => {
    await get(base, '/api/wallets?scope=transfer');
    const blob = asked.join('').toLowerCase();
    for (const w of ks.walletsWithRole('dest')) assert.ok(blob.includes(w.address.toLowerCase().slice(2)));
    for (const role of ['dev', 'bundle']) {
      for (const w of ks.walletsWithRole(role)) assert.ok(!blob.includes(w.address.toLowerCase().slice(2)), role);
    }
  });
});

test('generate: dest works, a second source is refused, an unknown role is 400', async () => {
  const ks = reset();
  await withServer(ctxWith(), async (base) => {
    let r = await post(base, '/api/wallets/generate', { role: 'dest', count: 2 });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).length, 2);
    assert.equal(ks.walletsWithRole('dest').length, 2);

    r = await post(base, '/api/wallets/generate', { role: 'source' });
    assert.equal(r.status, 200);
    r = await post(base, '/api/wallets/generate', { role: 'source' });
    assert.equal(r.status, 400);
    assert.equal(ks.walletsWithRole('source').length, 1);

    r = await post(base, '/api/wallets/generate', { role: 'admin' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /role/);
  });
});

test('the cap counts per target role and names the role', async () => {
  const ks = reset();
  ks.generate(2, { role: 'bundle' });
  await withServer(ctxWith(2), async (base) => {
    let r = await post(base, '/api/wallets/generate', { role: 'bundle', count: 1 });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /bundle wallets/);

    r = await post(base, '/api/wallets/generate', { role: 'dest', count: 2 });
    assert.equal(r.status, 200);
    r = await post(base, '/api/wallets/generate', { role: 'dest', count: 1 });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /destination wallets/);
    assert.equal(ks.walletsWithRole('dest').length, 2);
    assert.equal(ks.walletsWithRole('bundle').length, 2);
  });
  const ks2 = reset();
  ks2.generate(2, { role: 'dest' });
  await withServer(ctxWith(2), async (base) => {
    const r = await post(base, '/api/wallets/generate', { role: 'bundle', count: 2 });
    assert.equal(r.status, 200);
  });
});

test('backup is scoped: transfer exports source + dest only, none exports dev + bundle only', async () => {
  seed();
  await withServer(ctxWith(), async (base) => {
    let r = await post(base, '/api/wallets/backup', { confirm: true, scope: 'transfer' });
    assert.equal(r.status, 200);
    let body = await r.json();
    assert.equal(body.count, 4);
    assert.equal(body.walletScope, 'transfer');
    assert.deepEqual([...new Set(body.wallets.map((w) => w.role))].sort(), ['dest', 'source']);

    r = await post(base, '/api/wallets/backup', { confirm: true });
    body = await r.json();
    assert.equal(body.count, 3);
    assert.equal(body.walletScope, 'launch');
    assert.deepEqual([...new Set(body.wallets.map((w) => w.role))].sort(), ['bundle', 'dev']);

    r = await post(base, '/api/wallets/backup', { confirm: true, scope: 'transfer', role: 'dev' });
    assert.equal(r.status, 400);
    r = await post(base, '/api/wallets/backup', { confirm: true, scope: 'nope' });
    assert.equal(r.status, 400);
  });
});

test('pin: a backup never crosses scopes, by ids or by role', async () => {
  const ks = seed();
  const [dev] = ids(ks, 'dev');
  const [bundle] = ids(ks, 'bundle');
  const [source] = ids(ks, 'source');
  const [dest] = ids(ks, 'dest');
  const warn = console.warn;
  console.warn = () => {};
  try {
    await withServer(ctxWith(), async (base) => {
      // The transfer wallets' ids, asked for on the launch scope: the floor drops them all.
      let r = await post(base, '/api/wallets/backup', { confirm: true, scope: 'launch', walletIds: [source, dest] });
      assert.equal(r.status, 200);
      let body = await r.json();
      assert.equal(body.count, 0);
      assert.deepEqual(body.wallets, []);
      assert.equal(body.walletScope, 'launch');

      // And the other way round.
      r = await post(base, '/api/wallets/backup', { confirm: true, scope: 'transfer', walletIds: [dev, bundle] });
      assert.equal(r.status, 200);
      body = await r.json();
      assert.equal(body.count, 0);
      assert.deepEqual(body.wallets, []);
      assert.equal(body.walletScope, 'transfer');

      // A transfer role on the launch scope is refused outright.
      r = await post(base, '/api/wallets/backup', { confirm: true, scope: 'launch', role: 'dest' });
      assert.equal(r.status, 400);
      assert.match((await r.json()).error, /role must be one of dev, bundle/);
    });
  } finally {
    console.warn = warn;
  }
});

test("a full backup's note names the other tab's wallets as NOT in the file, in the dialog's words", async () => {
  seed();
  await withServer(ctxWith(), async (base) => {
    const launch = await (await post(base, '/api/wallets/backup', { confirm: true })).json();
    assert.equal(launch.walletScope, 'launch');
    assert.equal(
      launch.note,
      "It is the dev wallet and the bundle wallets. The Transfer tab's source and destination wallets are NOT in this file — back them up from the Transfer tab."
    );
    assert.doesNotMatch(launch.note, /every wallet/i);

    const transfer = await (await post(base, '/api/wallets/backup', { confirm: true, scope: 'transfer' })).json();
    assert.equal(transfer.walletScope, 'transfer');
    assert.equal(
      transfer.note,
      "It is the source wallet and the destination wallets. The Launch tab's wallets are NOT in this file — back them up from the Launch tab."
    );
  });
});

test('an RPC failure on GET /wallets is not a 400; a bad scope still is', async () => {
  seed();
  const ctx = ctxWith();
  ctx.read = fakeRpc({
    eth_getBalance: () => {
      throw new Error('rpc down');
    },
  });
  await withServer(ctx, async (base) => {
    const r = await get(base, '/api/wallets');
    assert.notEqual(r.status, 400);
    assert.equal(r.status, 500);
    assert.equal((await get(base, '/api/wallets?scope=nope')).status, 400);
  });
});
