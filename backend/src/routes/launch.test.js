'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-launch-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for launch';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { keystoreFor } = require('../wallets/keystore');
const { createJobStore } = require('../jobs/store');
const { withServer } = require('../../test/helpers/server');
const { makePreflightCtx } = require('../../test/helpers/preflightCtx');

const ks = keystoreFor('default');
if (!ks.list().some((w) => w.role === 'dev')) ks.generate(1, { role: 'dev' });
ks.generate(2, { role: 'bundle' });
const [B1, B2] = ks.bundleWallets();

const KEY = { 'x-api-key': 'k' };
const JSON_H = { 'content-type': 'application/json', ...KEY };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const body = (o = {}) => ({
  name: 'Test', symbol: 'TST', description: '', socials: {}, logoURI: 'ipfs://logo', supplyTokens: '',
  quote: '0x0000000000000000000000000000000000000000', tierPct: 1, windowSec: 0, feeRoute: { kind: 'dev' },
  firstBuy: '1', buys: [{ walletId: B1.id, amount: '0.1' }, { walletId: B2.id, amount: '0.2' }], slippageBps: 100, approveAfterBuy: true, ...o,
});

function makeCtx(over) {
  const ctx = makePreflightCtx(over);
  ctx.jobs = createJobStore({ dir: fs.mkdtempSync(path.join(dir, 'jobs-')), now: ctx.now });
  return ctx;
}
const preflightPost = (base, b, headers = JSON_H) => fetch(`${base}/api/launch/preflight`, { method: 'POST', headers, body: JSON.stringify(b) });

test('POST /launch/logo without the API key is 401, and nothing is uploaded', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/api/launch/logo`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG });
    assert.equal(r.status, 401);
    assert.deepEqual(ctx.images, []);
  });
});

test('POST /launch/logo with an image/png body uploads the bytes and returns { uri, url }', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/api/launch/logo`, { method: 'POST', headers: { 'content-type': 'image/png', ...KEY }, body: PNG });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { uri: 'ipfs://img', url: 'https://api.example/metadata/i1/image' });
    assert.equal(ctx.images.length, 1);
    assert.equal(ctx.images[0].type, 'image/png');
    assert.deepEqual(Buffer.from(ctx.images[0].bytes), PNG);
  });
});

test('POST /launch/logo refuses image/svg+xml and an empty body with 400', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const svg = await fetch(`${base}/api/launch/logo`, { method: 'POST', headers: { 'content-type': 'image/svg+xml', ...KEY }, body: '<svg/>' });
    assert.equal(svg.status, 400);
    assert.match((await svg.json()).error, /PNG, JPEG, WebP or GIF/);
    const empty = await fetch(`${base}/api/launch/logo`, { method: 'POST', headers: { 'content-type': 'image/png', ...KEY }, body: Buffer.alloc(0) });
    assert.equal(empty.status, 400);
    assert.deepEqual(ctx.images, []);
  });
});

test('POST /launch/logo passes a Montra refusal on as a client error, not a 500', async () => {
  const ctx = makeCtx();
  ctx.metadata.uploadImage = async () => { throw Object.assign(new Error('Montra metadata /api/metadata/image: too many uploads'), { name: 'MetadataError', status: 429 }); };
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/api/launch/logo`, { method: 'POST', headers: { 'content-type': 'image/png', ...KEY }, body: PNG });
    assert.equal(r.status, 429);
    assert.match((await r.json()).error, /too many uploads/);
  });
});

test('POST /launch/preflight without the API key is 401', async () => {
  await withServer(makeCtx(), async (base) => {
    const r = await preflightPost(base, body(), { 'content-type': 'application/json' });
    assert.equal(r.status, 401);
  });
});

test('POST /launch/preflight with a bad input is 422 with plan.errors, and stores no job', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await preflightPost(base, body({ name: '' }));
    assert.equal(r.status, 422);
    const { plan, planId } = await r.json();
    assert.equal(planId, undefined);
    assert.equal(plan.ok, false);
    assert.ok(plan.errors.includes('The token needs a name.'));
    assert.deepEqual(ctx.jobs.list('default'), []);
  });
});

test('POST /launch/preflight on success returns planId; the job is a planned launch holding the plan and the mode', async () => {
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await preflightPost(base, { ...body(), unexpected: 'dropped' });
    const text = await r.text();
    assert.equal(r.status, 200, text);
    assert.equal(text.includes('"raw"'), false);
    const { planId, plan } = JSON.parse(text);
    assert.equal(plan.ok, true);
    const job = ctx.jobs.get('default', planId);
    assert.equal(job.type, 'launch');
    assert.equal(job.status, 'planned');
    assert.equal(job.data.dryRun, true);
    assert.deepEqual(job.data.plan, plan);
    assert.equal(job.data.input.name, 'Test');
    assert.equal('unexpected' in job.data.input, false);
    assert.equal(plan.dev.address, ks.devWallet().address);
    assert.deepEqual(plan.buys.map((b) => b.walletId), [B1.id, B2.id]);
    assert.deepEqual(ctx.touchedSendSide, []);
  });
});

test('a preflight made in live mode stores dryRun false', async () => {
  const ctx = makeCtx();
  ctx.config = { ...ctx.config, dryRun: false };
  await withServer(ctx, async (base) => {
    const r = await preflightPost(base, body());
    assert.equal(r.status, 200);
    const { planId } = await r.json();
    assert.equal(ctx.jobs.get('default', planId).data.dryRun, false);
  });
});

// ---------------------------------------------------------------- LAUNCH + BUY routes

const { createRunner } = require('../jobs/runner');
const { historyFor } = require('../store/history');
const { overlayRpc } = require('../../test/helpers/fakeRpc');
const pending = require('../jobs/pending');

// A seam for the race test: the routes capture assertNoPendingSends when createApp first
// requires them (inside the first test), so wrapping the export here reaches them.
const realAssertNoPendingSends = pending.assertNoPendingSends;
let pendingGate = null;
pending.assertNoPendingSends = async (...a) => { await realAssertNoPendingSends(...a); if (pendingGate) await pendingGate(); };

const DEV = ks.devWallet().address;
const until = async (fn) => { for (let i = 0; i < 200; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const post = (base, p, b, headers = JSON_H) => fetch(`${base}${p}`, { method: 'POST', headers, body: JSON.stringify(b) });

// The preflight fake plus a runner, a recording dry-run sender, and the pending-send reads.
function makeLaunchCtx(over, { receipt = null, known = null } = {}) {
  const ctx = makeCtx(over);
  ctx.runner = createRunner({ store: ctx.jobs, now: ctx.now });
  ctx.sleep = async () => {};
  ctx.read = overlayRpc(ctx.read, {
    eth_getTransactionReceipt: () => receipt,
    eth_getTransactionByHash: () => known,
  });
  ctx.sends = [];
  ctx.sender = {
    send: async (o) => {
      ctx.sends.push({ from: o.wallet.address, kind: o.kind });
      await o.persist({ status: 'signed', hash: '0x01', nonce: 0, dryRun: true });
      return { dryRun: true, hash: '0x01', nonce: 0 };
    },
    resend: async () => { throw new Error('nothing is resent in these tests'); },
  };
  return ctx;
}
async function planned(ctx, base) {
  const r = await preflightPost(base, body());
  assert.equal(r.status, 200, await r.clone().text());
  return (await r.json()).planId;
}
const launchPost = (base, b, headers) => post(base, '/api/launch', b, headers);

test('POST /launch without the API key is 401 and starts nothing', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    const r = await launchPost(base, { planId, confirm: true }, { 'content-type': 'application/json' });
    assert.equal(r.status, 401);
    assert.equal(ctx.jobs.get('default', planId).status, 'planned');
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch without confirm === true is 400, and the plan stays planned', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    for (const b of [{ planId }, { planId, confirm: 'true' }, { planId, confirm: 1 }, { planId, confirm: false }]) {
      const r = await launchPost(base, b);
      assert.equal(r.status, 400, JSON.stringify(b));
      assert.match((await r.json()).error, /confirm/);
    }
    assert.equal(ctx.jobs.get('default', planId).status, 'planned');
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch with a plan older than 30 minutes is 409 "run Preflight again"', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    const t0 = ctx.now();
    ctx.now = () => t0 + 30 * 60 * 1000 + 1;
    const r = await launchPost(base, { planId, confirm: true });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /run Preflight again/);
    assert.equal(ctx.jobs.get('default', planId).status, 'planned');
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch for an unknown, a malformed, or a non-launch id is 409 "run Preflight again"', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const fund = ctx.jobs.create('default', 'fund', { targets: [], dryRun: true });
    for (const planId of ['missing', '../etc', fund.id, 42]) {
      const r = await launchPost(base, { planId, confirm: true });
      assert.equal(r.status, 409, String(planId));
      assert.match((await r.json()).error, /run Preflight again/);
    }
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch starts a planned job: 200 with status running, the dry run signs one launch, and a second POST is 409', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    const r = await launchPost(base, { planId, confirm: true });
    const text = await r.text();
    assert.equal(r.status, 200, text);
    const { job } = JSON.parse(text);
    assert.equal(job.id, planId);
    assert.equal(job.status, 'running');
    await until(() => ctx.jobs.get('default', planId).status !== 'running');
    const done = ctx.jobs.get('default', planId);
    assert.equal(done.status, 'done', done.error);
    assert.equal(done.data.result.dryRun, true);
    assert.deepEqual(ctx.sends, [{ from: DEV, kind: 'launch' }]);
    const again = await launchPost(base, { planId, confirm: true });
    assert.equal(again.status, 409);
    assert.equal(ctx.sends.length, 1);
  });
});

test('POST /launch twice at once starts the job only once', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    const [a, b] = await Promise.all([launchPost(base, { planId, confirm: true }), launchPost(base, { planId, confirm: true })]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    await until(() => ctx.jobs.get('default', planId).status !== 'running');
    assert.equal(ctx.sends.length, 1);
  });
});

test('a plan started (and finished) by another request during the pending-send check is not started again', async () => {
  const ctx = makeLaunchCtx();
  const starts = [];
  // A runner whose job finishes at once, so its account lock is already released.
  ctx.runner = { start: ({ user, job }) => { starts.push(job.id); return ctx.jobs.update(user, job.id, (j) => { j.status = 'done'; }); } };
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    let arrived = 0;
    let release;
    const both = new Promise((r) => { release = r; });
    pendingGate = async () => { arrived += 1; if (arrived === 2) release(); await both; };
    try {
      const [a, b] = await Promise.all([launchPost(base, { planId, confirm: true }), launchPost(base, { planId, confirm: true })]);
      assert.deepEqual([a.status, b.status].sort(), [200, 409]);
      assert.equal(starts.length, 1);
    } finally {
      pendingGate = null;
    }
  });
});

test('POST /launch of a plan made in dry run, on a live server, is 409 and sends nothing', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.config = { ...ctx.config, dryRun: false };
    const r = await launchPost(base, { planId, confirm: true });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /DRY_RUN/);
    assert.equal(ctx.jobs.get('default', planId).status, 'planned');
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch is 409 while an earlier job has a send from the dev wallet that may still land', async () => {
  const ctx = makeLaunchCtx({}, { known: { hash: '0xold' } });
  await withServer(ctx, async (base) => {
    const old = ctx.jobs.create('default', 'fund', { targets: [], dryRun: true });
    ctx.jobs.update('default', old.id, (j) => { j.status = 'failed'; j.steps = { x: { status: 'sent', raw: '0xOLD', hash: '0xold', nonce: 2, kind: 'transfer', from: DEV } }; });
    const planId = await planned(ctx, base);
    const r = await launchPost(base, { planId, confirm: true });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /may still land/);
    assert.equal(ctx.jobs.get('default', planId).status, 'planned');
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch is 409 while an earlier job has a send from a buy wallet that may still land', async () => {
  const ctx = makeLaunchCtx({}, { known: { hash: '0xold' } });
  await withServer(ctx, async (base) => {
    const old = ctx.jobs.create('default', 'sweep', { walletIds: [], tokens: [], dryRun: true });
    ctx.jobs.update('default', old.id, (j) => { j.status = 'failed'; j.steps = { x: { status: 'sent', raw: '0xOLD', hash: '0xold', nonce: 2, kind: 'transfer', from: B2.address } }; });
    const planId = await planned(ctx, base);
    assert.equal((await launchPost(base, { planId, confirm: true })).status, 409);
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch is 409 when the dev wallet is not the one the plan was made for', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.jobs.update('default', planId, (j) => { j.data.plan.dev.address = B1.address; });
    const r = await launchPost(base, { planId, confirm: true });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, 'The dev wallet changed since Preflight; run Preflight again.');
    assert.deepEqual(ctx.sends, []);
  });
});

test('GET /launch/:id returns the job without any raw; an unknown or non-launch id is 404', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.jobs.update('default', planId, (j) => { j.steps.launch = { status: 'sent', raw: '0xSECRETRAW', hash: '0xh', nonce: 1, kind: 'launch', from: DEV }; });
    const r = await fetch(`${base}/api/launch/${planId}`);
    const text = await r.text();
    assert.equal(r.status, 200);
    assert.equal(text.includes('0xSECRETRAW'), false);
    assert.equal(JSON.parse(text).job.steps.launch.hash, '0xh');
    const fund = ctx.jobs.create('default', 'fund', { targets: [] });
    assert.equal((await fetch(`${base}/api/launch/missing`)).status, 404);
    assert.equal((await fetch(`${base}/api/launch/${fund.id}`)).status, 404);
    assert.equal((await fetch(`${base}/api/launch/bad.id`)).status, 404);
  });
});

test('POST /launch/:id/resume refuses a done, planned or running job with 409', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    for (const status of ['done', 'planned', 'running']) {
      ctx.jobs.update('default', planId, (j) => { j.status = status; });
      const r = await post(base, `/api/launch/${planId}/resume`, {});
      assert.equal(r.status, 409, status);
    }
    assert.deepEqual(ctx.sends, []);
    assert.equal((await post(base, '/api/launch/missing/resume', {})).status, 404);
  });
});

test('POST /launch/:id/resume needs the API key', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.jobs.update('default', planId, (j) => { j.status = 'failed'; });
    assert.equal((await post(base, `/api/launch/${planId}/resume`, {}, { 'content-type': 'application/json' })).status, 401);
    assert.deepEqual(ctx.sends, []);
  });
});

for (const status of ['stopped', 'failed', 'needs-reconcile']) {
  test(`POST /launch/:id/resume restarts a ${status} launch job`, async () => {
    const ctx = makeLaunchCtx();
    await withServer(ctx, async (base) => {
      const planId = await planned(ctx, base);
      ctx.jobs.update('default', planId, (j) => { j.status = status; });
      const r = await post(base, `/api/launch/${planId}/resume`, {});
      assert.equal(r.status, 200, await r.clone().text());
      assert.equal((await r.json()).job.status, 'running');
      await until(() => ctx.jobs.get('default', planId).status !== 'running');
      assert.equal(ctx.jobs.get('default', planId).status, 'done');
      assert.equal(ctx.sends.length, 1);
    });
  });
}

test('POST /launch/:id/resume refuses a job made in the other DRY_RUN mode', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.jobs.update('default', planId, (j) => { j.status = 'failed'; });
    ctx.config = { ...ctx.config, dryRun: false };
    const r = await post(base, `/api/launch/${planId}/resume`, {});
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /DRY_RUN/);
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch/:id/resume of a launch that never posted anything, older than 30 minutes, is 409 "run Preflight again"', async () => {
  const ctx = makeLaunchCtx();
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.jobs.update('default', planId, (j) => { j.status = 'failed'; j.steps.launch = { status: 'refused', hash: '0xr', nonce: 1, kind: 'launch', from: DEV }; });
    const t0 = ctx.now();
    ctx.now = () => t0 + 31 * 60 * 1000;
    const r = await post(base, `/api/launch/${planId}/resume`, {});
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /run Preflight again/);
    assert.deepEqual(ctx.sends, []);
  });
});

test('POST /launch/:id/resume of an old launch whose transaction may be on the wire is allowed: it resends, never re-plans', async () => {
  const ctx = makeLaunchCtx();
  let resent = 0;
  ctx.sender.resend = async (o) => {
    resent += 1;
    await o.persist({ status: 'sent', raw: o.raw, hash: o.hash, nonce: o.nonce });
    throw Object.assign(new Error('still unconfirmed'), { name: 'SendError', action: 'unconfirmed', hash: o.hash, maybeSent: true });
  };
  await withServer(ctx, async (base) => {
    const planId = await planned(ctx, base);
    ctx.jobs.update('default', planId, (j) => { j.status = 'failed'; j.data.dryRun = false; j.steps.launch = { status: 'sent', raw: '0xRAW', hash: '0xh', nonce: 1, kind: 'launch', from: DEV }; });
    ctx.config = { ...ctx.config, dryRun: false };
    const t0 = ctx.now();
    ctx.now = () => t0 + 2 * 60 * 60 * 1000;
    const r = await post(base, `/api/launch/${planId}/resume`, {});
    assert.equal(r.status, 200, await r.clone().text());
    await until(() => ctx.jobs.get('default', planId).status !== 'running');
    const job = ctx.jobs.get('default', planId);
    assert.equal(job.status, 'failed');
    assert.match(job.error, /may still land/);
    assert.equal(resent, 1);
    assert.deepEqual(ctx.sends, []);
  });
});

test("GET /launches returns this user's launch history", async () => {
  const ctx = makeLaunchCtx();
  historyFor('default').record({ plan: { params: { name: 'Hist', symbol: 'H' } }, result: { token: '0x00000000000000000000000000000000000000aa', launch: { hash: '0xh' }, buys: [] } });
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/api/launches`);
    assert.equal(r.status, 200);
    const { launches } = await r.json();
    assert.ok(Array.isArray(launches));
    assert.equal(launches[0].token, '0x00000000000000000000000000000000000000aa');
    assert.equal(launches[0].params.name, 'Hist');
  });
});
