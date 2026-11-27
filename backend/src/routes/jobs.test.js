'use strict';
// GET /api/jobs: the caller's recent jobs, so the console can open any earlier job by id
// (the pending-send 409 names one). Behind the API key, scoped to the caller, raw stripped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-jobs-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for jobs';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const users = require('../users/users');
const { createJobStore } = require('../jobs/store');
const { withServer } = require('../../test/helpers/server');

function makeCtx() {
  let t = 1_000_000_000_000;
  const now = () => (t += 1000);
  const jobs = createJobStore({ dir: fs.mkdtempSync(path.join(dir, 'store-')), now });
  return {
    config: { dryRun: true, chainId: 99901, apiKey: 'k', maxWallets: 25 },
    now,
    jobs,
    rpcHealth: async () => ({ ok: true, sends: { enabled: true, reason: null }, route: 'direct', reason: null }),
  };
}
const get = (base, q = '', key = 'k') => fetch(`${base}/api/jobs${q}`, { headers: key ? { 'x-api-key': key } : {} });

function seed(ctx, user) {
  const made = [];
  for (const type of ['fund', 'sweep', 'launch', 'sell', 'fund']) {
    const j = ctx.jobs.create(user, type, { dryRun: true });
    ctx.jobs.update(user, j.id, (x) => { x.status = 'failed'; x.error = `${type} failed`; x.steps = { a: { status: 'sent', raw: '0xSECRETRAW', hash: '0xh', nonce: 1 } }; });
    made.push(j);
  }
  return made;
}

test('GET /api/jobs needs the API key', async () => {
  await withServer(makeCtx(), async (base) => {
    assert.equal((await get(base, '', null)).status, 401);
    assert.equal((await get(base, '', 'wrong')).status, 401);
  });
});

test('GET /api/jobs lists the caller\'s jobs newest first, with every raw stripped', async () => {
  const ctx = makeCtx();
  const made = seed(ctx, 'default');
  await withServer(ctx, async (base) => {
    const r = await get(base);
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.equal(text.includes('SECRETRAW'), false);
    assert.equal(text.includes('"raw"'), false);
    const { jobs } = JSON.parse(text);
    assert.deepEqual(jobs.map((j) => j.id), made.map((j) => j.id).reverse());
    assert.deepEqual(jobs.map((j) => j.type), ['fund', 'sell', 'launch', 'sweep', 'fund']);
    assert.equal(jobs[0].status, 'failed');
    assert.equal(jobs[0].error, 'fund failed');
    assert.equal(jobs[0].steps.a.hash, '0xh');
  });
});

test('GET /api/jobs filters by type and honours limit; a bad type or limit is a 400', async () => {
  const ctx = makeCtx();
  const made = seed(ctx, 'default');
  await withServer(ctx, async (base) => {
    const funds = (await (await get(base, '?type=fund')).json()).jobs;
    assert.deepEqual(funds.map((j) => j.id), [made[4].id, made[0].id]);
    const two = (await (await get(base, '?limit=2')).json()).jobs;
    assert.deepEqual(two.map((j) => j.id), [made[4].id, made[3].id]);
    const one = (await (await get(base, '?type=sell&limit=1')).json()).jobs;
    assert.deepEqual(one.map((j) => j.type), ['sell']);
    for (const q of ['?type=nope', '?limit=0', '?limit=101', '?limit=2.5', '?limit=abc']) {
      assert.equal((await get(base, q)).status, 400, q);
    }
  });
});

test('GET /api/jobs never shows another user\'s jobs', async () => {
  users._reset();
  const ivan = users.create('ivan').key;
  const alice = users.create('alice').key;
  const ctx = makeCtx();
  const mine = seed(ctx, 'ivan');
  const theirs = seed(ctx, 'alice');
  await withServer(ctx, async (base) => {
    const a = (await (await get(base, '', ivan)).json()).jobs;
    const b = (await (await get(base, '', alice)).json()).jobs;
    assert.deepEqual(a.map((j) => j.id).sort(), mine.map((j) => j.id).sort());
    assert.deepEqual(b.map((j) => j.id).sort(), theirs.map((j) => j.id).sort());
    assert.ok(a.every((j) => j.user === 'ivan'));
    // Once users exist, the single-tenant key opens nothing.
    assert.equal((await get(base, '', 'k')).status, 401);
  });
});
