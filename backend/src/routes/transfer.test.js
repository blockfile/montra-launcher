'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-transfer-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for transfer';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { keystoreFor } = require('../wallets/keystore');
const { createJobStore } = require('../jobs/store');
const { createRunner } = require('../jobs/runner');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { withServer } = require('../../test/helpers/server');
const { publicJob, assertSameMode } = require('./jobView');

const ks = keystoreFor('default');
if (!ks.list().some((w) => w.role === 'dev')) ks.generate(1, { role: 'dev' });
ks.generate(2, { role: 'bundle' });
const [B1, B2] = ks.bundleWallets();
const DEV = ks.devWallet().address;

const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body, headers = H) => fetch(`${base}${p}`, { method: 'POST', headers, body: JSON.stringify(body) });
const until = async (fn) => { for (let i = 0; i < 100; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };

const OPEN = { ok: true, sends: { enabled: true, reason: null, retryAfter: null }, route: 'direct', reason: null };

function makeCtx({ dryRun = true, clock = () => 1_000_000_000_000, receipt = null, count = 0, health = OPEN } = {}) {
  const jobs = createJobStore({ dir: fs.mkdtempSync(path.join(dir, 'jobs-')), now: clock });
  const sends = [];
  return {
    sends,
    config: { dryRun, chainId: 99901, apiKey: 'k', maxWallets: 25 },
    now: clock,
    rpcHealth: async () => health,
    jobs,
    runner: createRunner({ store: jobs, now: clock }),
    montra: { addresses: async () => ({ router: '0x00000000000000000000000000000000000000d1' }) },
    read: fakeRpc({ eth_getBalance: () => '0x0', eth_getBlockByNumber: () => ({ number: '0x10', timestamp: '0x5f5e100', baseFeePerGas: '0x5' }), eth_getTransactionReceipt: () => receipt, eth_getTransactionByHash: () => null, eth_getTransactionCount: () => `0x${count.toString(16)}` }),
    sender: {
      send: async (o) => {
        sends.push({ from: o.wallet.address, to: o.tx.to });
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xSECRETRAW', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async () => ({}),
    },
  };
}

test('POST /transfer/fund needs the API key', async () => {
  await withServer(makeCtx(), async (base) => {
    const r = await post(base, '/api/transfer/fund', { targets: [] }, { 'content-type': 'application/json' });
    assert.equal(r.status, 401);
  });
});

test('fund starts a running job, and GET never exposes any raw', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { targets: [{ walletId: B1.id, hype: '0.05' }, { walletId: B2.id, hype: '0.1' }] });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.ok(job.id);
    assert.equal(job.status, 'running');
    assert.equal(job.data.dryRun, true);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.equal(ctx.jobs.get('default', job.id).steps[`hype:${B1.id}`].raw, '0xSECRETRAW'); // stored on disk
    const text = await (await fetch(`${base}/api/transfer/fund/${job.id}`)).text();
    assert.equal(text.includes('"raw"'), false);
    assert.equal(JSON.parse(text).job.steps[`hype:${B1.id}`].status, 'mined');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[DEV, B1.address], [DEV, B2.address]]);
  });
});

test('a target that is not a bundle wallet is a 400 naming it', async () => {
  await withServer(makeCtx(), async (base) => {
    const r = await post(base, '/api/transfer/fund', { targets: [{ walletId: 'nope', hype: '1' }] });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /nope/);
  });
});

test('a non-numeric amount, a duplicate target, a bad mode and no targets are each a 400', async () => {
  await withServer(makeCtx(), async (base) => {
    for (const body of [
      { targets: [{ walletId: B1.id, hype: 'abc' }] },
      { targets: [{ walletId: B1.id, hype: '1' }, { walletId: B1.id, hype: '1' }] },
      { mode: 'weird', targets: [{ walletId: B1.id, hype: '1' }] },
      { targets: [] },
    ]) {
      const r = await post(base, '/api/transfer/fund', body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });
});

test('stop is 200, and an unknown job is 404', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const job = ctx.jobs.create('default', 'fund', { targets: [] });
    assert.equal((await post(base, `/api/transfer/fund/${job.id}/stop`, {})).status, 200);
    assert.equal((await post(base, '/api/transfer/fund/missing/stop', {})).status, 404);
  });
});

test('resume refuses a job created in the other DRY_RUN mode with 409', async () => {
  const ctx = makeCtx({ dryRun: false });
  await withServer(ctx, async (base) => {
    const job = ctx.jobs.create('default', 'fund', { quote: '0x0000000000000000000000000000000000000000', mode: 'exact', targets: [], dryRun: true });
    const r = await post(base, `/api/transfer/fund/${job.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /DRY_RUN/);
  });
});

test('assertSameMode treats a missing dryRun flag as false', () => {
  assert.throws(() => assertSameMode({ config: { dryRun: true } }, { data: {} }), (e) => e.status === 409);
  assert.doesNotThrow(() => assertSameMode({ config: { dryRun: false } }, { data: {} }));
});

test('publicJob strips raw from every step and leaves the rest', () => {
  const out = publicJob({ id: 'j', steps: { a: { raw: '0x1', hash: '0xh' }, b: { raw: '0x2', status: 'sent' } } });
  assert.deepEqual(out.steps, { a: { hash: '0xh' }, b: { status: 'sent' } });
  assert.equal(publicJob(null), null);
});

test('budget counts only the dev wallet mined transfer/approval steps inside 24 h', async () => {
  const NOW = 1_000_000_000_000;
  const ctx = makeCtx({ clock: () => NOW });
  const job = ctx.jobs.create('default', 'fund', {});
  const H1 = 60 * 60 * 1000;
  ctx.jobs.update('default', job.id, (j) => {
    j.steps = {
      a: { status: 'mined', kind: 'transfer', from: DEV, minedAt: NOW - H1 },
      b: { status: 'mined', kind: 'approval', from: DEV.toLowerCase(), minedAt: NOW - 23 * H1 },
      c: { status: 'mined', kind: 'transfer', from: DEV, minedAt: NOW - 25 * H1 }, // too old
      d: { status: 'mined', kind: 'transfer', from: B1.address, minedAt: NOW - H1 }, // not the dev wallet
      e: { status: 'sent', kind: 'transfer', from: DEV, minedAt: NOW - H1 }, // not mined
      f: { status: 'mined', kind: 'trade', from: DEV, minedAt: NOW - H1 }, // not a transfer
    };
  });
  await withServer(ctx, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/transfer/budget`)).json(), { used: 2, limit: 600 });
  });
});

const earlier = (ctx, over = {}) => {
  const old = ctx.jobs.create('default', 'fund', { quote: '0x0000000000000000000000000000000000000000', mode: 'topup', targets: [], dryRun: true });
  ctx.jobs.update('default', old.id, (j) => { j.status = 'failed'; j.steps = { ['hype:' + B1.id]: { status: 'sent', raw: '0xOLD', hash: '0xold', nonce: 5, kind: 'transfer', from: DEV, ...over } }; });
  return old;
};
const fund1 = (base) => post(base, '/api/transfer/fund', { mode: 'topup', targets: [{ walletId: B1.id, hype: '0.05' }] });

test('a new fund is refused (409) while an earlier job transfer may still land, and nothing is sent', async () => {
  const ctx = makeCtx({ count: 5 });
  earlier(ctx);
  await withServer(ctx, async (base) => {
    const r = await fund1(base);
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /may still land or has not been recorded/);
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.jobs.list('default', { type: 'fund' }).length, 1);
  });
});

test('a new fund is refused when the earlier transfer has a receipt that was not recorded', async () => {
  const ctx = makeCtx({ count: 9, receipt: { blockNumber: '0x1' } });
  earlier(ctx);
  await withServer(ctx, async (base) => {
    assert.equal((await fund1(base)).status, 409);
    assert.equal(ctx.sends.length, 0);
  });
});

test('a provably dead earlier step is dropped only on a second check 15 s later, then the new fund starts', async () => {
  const t = { now: 1_000_000_000_000 };
  const ctx = makeCtx({ count: 6, clock: () => t.now });
  const old = earlier(ctx);
  await withServer(ctx, async (base) => {
    assert.equal((await fund1(base)).status, 409);
    assert.equal(ctx.jobs.get('default', old.id).steps['hype:' + B1.id].status, 'sent');
    t.now += 15_000;
    const r = await fund1(base);
    assert.equal(r.status, 200);
    assert.equal(ctx.jobs.get('default', old.id).steps['hype:' + B1.id].status, 'dropped');
    await until(() => ctx.sends.length === 1);
  });
});

test('an earlier step refused before posting (refused) does not block a new fund', async () => {
  const ctx = makeCtx({ count: 0 });
  const old = earlier(ctx, { status: 'refused', code: 'gas-low' });
  await withServer(ctx, async (base) => {
    assert.equal((await fund1(base)).status, 200);
    assert.equal(ctx.jobs.get('default', old.id).steps['hype:' + B1.id].status, 'refused');
  });
});

test('a pending step from an unrelated wallet does not block a new fund', async () => {
  const ctx = makeCtx({ count: 0 });
  earlier(ctx, { from: B2.address });
  await withServer(ctx, async (base) => {
    assert.equal((await fund1(base)).status, 200);
  });
});

const TOKEN = '0x00000000000000000000000000000000000000a1';
const sweep = (base, body) => post(base, '/api/transfer/sweep', body);

test('POST /transfer/sweep needs the API key', async () => {
  await withServer(makeCtx(), async (base) => {
    assert.equal((await post(base, '/api/transfer/sweep', { walletIds: [B1.id] }, { 'content-type': 'application/json' })).status, 401);
  });
});

test('sweep: an unknown wallet, the dev wallet, a duplicate, and no wallets are each a 400', async () => {
  await withServer(makeCtx(), async (base) => {
    const dev = ks.devWallet();
    for (const body of [{ walletIds: ['nope'] }, { walletIds: [dev.id] }, { walletIds: [B1.id, B1.id] }, { walletIds: [] }, { walletIds: [B1.id], token: 'junk' }]) {
      assert.equal((await sweep(base, body)).status, 400, JSON.stringify(body));
    }
  });
});

test('sweep starts a job with tokens = [token, quote] minus HYPE, and GET never exposes raw', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await sweep(base, { walletIds: [B1.id, B2.id], token: TOKEN, quote: '0x0000000000000000000000000000000000000000' });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.equal(job.status, 'running');
    assert.deepEqual(job.data.tokens, [TOKEN].map((a) => require('ethers').getAddress(a)));
    assert.deepEqual(job.data.walletIds, [B1.id, B2.id]);
    await until(() => ctx.jobs.get('default', job.id).status !== 'running');
    const text = await (await fetch(`${base}/api/transfer/sweep/${job.id}`)).text();
    assert.equal(text.includes('"raw"'), false);
  });
});

test('a new sweep is refused (409) while an earlier transfer from the wallet may still land', async () => {
  const ctx = makeCtx({ count: 5 });
  earlier(ctx, { from: B1.address });
  await withServer(ctx, async (base) => {
    const r = await sweep(base, { walletIds: [B1.id] });
    assert.equal(r.status, 409);
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.jobs.list('default', { type: 'sweep' }).length, 0);
  });
});

test('sweep stop is 200, and the wrong type or an unknown job is 404', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const job = ctx.jobs.create('default', 'sweep', { walletIds: [], tokens: [] });
    const fund = ctx.jobs.create('default', 'fund', { targets: [] });
    assert.equal((await post(base, `/api/transfer/sweep/${job.id}/stop`, {})).status, 200);
    assert.equal((await post(base, `/api/transfer/sweep/${fund.id}/stop`, {})).status, 404);
    assert.equal((await post(base, '/api/transfer/sweep/missing/stop', {})).status, 404);
  });
});

// Montra's /health says whether a send would be taken now (docs 2255). Sends off, a reason, or an
// unreadable /health: nothing is started or resumed, so no step is signed into a refusal.
const CLOSED = [
  { ok: true, sends: { enabled: false, reason: 'off', retryAfter: null }, route: null, reason: 'off' },
  { ok: true, sends: { enabled: true, reason: 'inbox-stalled', retryAfter: null }, route: null, reason: 'inbox-stalled' },
  { ok: false, sends: null, route: null, reason: 'fetch failed' },
];

test('fund and sweep, start and resume, are refused 409 while Montra is not accepting sends, and nothing is sent', async () => {
  for (const health of CLOSED) {
    const ctx = makeCtx({ health });
    await withServer(ctx, async (base) => {
      const fundJob = ctx.jobs.create('default', 'fund', { quote: '0x0000000000000000000000000000000000000000', mode: 'exact', targets: [], dryRun: true });
      ctx.jobs.update('default', fundJob.id, (j) => { j.status = 'failed'; });
      const sweepJob = ctx.jobs.create('default', 'sweep', { walletIds: [B1.id], tokens: [], dryRun: true });
      ctx.jobs.update('default', sweepJob.id, (j) => { j.status = 'failed'; });
      for (const r of [
        await fund1(base),
        await sweep(base, { walletIds: [B1.id] }),
        await post(base, `/api/transfer/fund/${fundJob.id}/resume`, {}),
        await post(base, `/api/transfer/sweep/${sweepJob.id}/resume`, {}),
      ]) {
        assert.equal(r.status, 409, JSON.stringify(health));
        assert.match((await r.json()).error, /not accepting sends/);
      }
      assert.equal(ctx.sends.length, 0);
      assert.equal(ctx.jobs.get('default', fundJob.id).status, 'failed');
      assert.equal(ctx.jobs.get('default', sweepJob.id).status, 'failed');
      assert.equal(ctx.jobs.list('default').length, 2, 'no new job was created');
    });
  }
});

test('sweep resume refuses a job created in the other DRY_RUN mode with 409', async () => {
  const ctx = makeCtx({ dryRun: false });
  await withServer(ctx, async (base) => {
    const job = ctx.jobs.create('default', 'sweep', { walletIds: [B1.id], tokens: [], dryRun: true });
    const r = await post(base, `/api/transfer/sweep/${job.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /DRY_RUN/);
  });
});
