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
