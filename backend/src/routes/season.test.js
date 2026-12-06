'use strict';
// The Season tab over HTTP: its wallets are its own, a campaign starts only past every guard, a
// seed is claimable only once funded and aged, and the funder sweep can never touch a seed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-season-route-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for season routes';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { getAddress, Wallet } = require('ethers');
const { keystoreFor } = require('../wallets/keystore');
const { createJobStore } = require('../jobs/store');
const { createRunner } = require('../jobs/runner');
const { attach } = require('../season');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { withServer } = require('../../test/helpers/server');
const { fakeFetch } = require('../../test/helpers/fakeFetch');

const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body) => fetch(`${base}/api${p}`, { method: 'POST', headers: H, body: JSON.stringify(body || {}) });
const get = (base, p) => fetch(`${base}/api${p}`, { headers: H });
const del = (base, p) => fetch(`${base}/api${p}`, { method: 'DELETE', headers: H });
const json = async (res, status = 200) => { const body = await res.json(); assert.equal(res.status, status, JSON.stringify(body)); return body; };
const until = async (fn) => { for (let i = 0; i < 300; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const OPEN = { ok: true, sends: { enabled: true, reason: null, retryAfter: null }, route: 'direct', reason: null };
const FEE = 464718758619680n;
const HOUR = 3_600_000;
const PARAMS = { days: 1, perDayMin: 1, perDayMax: 10, gapMinMs: 60_000, gapMaxMs: 120_000, promptStart: true };
const depositFor = (user, recipient) => getAddress(`0x${(BigInt(user) ^ BigInt(recipient)).toString(16).padStart(40, '0')}`);

function wipe() {
  const ks = keystoreFor('default');
  for (const w of ks.list()) ks.remove(w.id);
  return ks;
}

// A context with a clock and timers the test drives, a Relay that fills at once, and a sender
// that mines at once. balances: address -> wei (default 1 HYPE).
function makeCtx({ dryRun = false, balances = {} } = {}) {
  let t = 1_700_000_000_000;
  const timers = [];
  const sends = [];
  const quotes = [];
  const data = fs.mkdtempSync(path.join(dir, 'data-'));
  const jobs = createJobStore({ dir: path.join(data, 'jobs'), now: () => t });
  const fetchImpl = fakeFetch([
    (url, init) => {
      if (!url.startsWith('https://relay.test/quote/v2')) return undefined;
      const b = JSON.parse(init.body);
      quotes.push({ user: getAddress(b.user), recipient: getAddress(b.recipient), tradeType: b.tradeType });
      const requestId = `0x${String(quotes.length).padStart(64, '0')}`;
      const input = b.tradeType === 'EXACT_INPUT';
      const value = (input ? BigInt(b.amount) : BigInt(b.amount) + FEE).toString();
      const out = (input ? BigInt(b.amount) - FEE : BigInt(b.amount)).toString();
      const depositAddress = depositFor(b.user, b.recipient);
      return { json: { requestId, steps: [{ id: 'deposit', requestId, depositAddress, items: [{ data: { from: b.user, to: depositAddress, data: '0x', value, chainId: 99901, gas: '21000' } }] }], details: { recipient: b.recipient, currencyOut: { amount: out } } } };
    },
    (url) => (url.startsWith('https://relay.test/intents/status/v3') ? { json: { status: 'success', txHashes: [`0x${'f1'.repeat(32)}`] } } : undefined),
  ]);
  const ctx = {
    sends,
    quotes,
    fetchImpl,
    sleep: async (ms) => { t += ms; },
    config: { dryRun, chainId: 99901, apiKey: 'k', maxWallets: 25, relayApiUrl: 'https://relay.test', dataDir: data, seasonedMinHours: 24, relaySweepMinWei: 2_000_000_000_000_000n },
    now: () => t,
    rpcHealth: async () => OPEN,
    jobs,
    runner: createRunner({ store: jobs, now: () => t }),
    read: fakeRpc({
      eth_getBalance: ([a]) => `0x${(balances[getAddress(a)] ?? 10n ** 18n).toString(16)}`,
      eth_getBlockByNumber: () => ({ number: '0x10', timestamp: '0x5f5e100', baseFeePerGas: '0x5' }),
      eth_getTransactionReceipt: () => null,
      eth_getTransactionByHash: () => null,
      eth_getTransactionCount: () => '0x0',
    }),
    sender: {
      send: async (o) => {
        const tx = typeof o.tx === 'function' ? o.tx({ maxFeePerGas: 10n }) : o.tx;
        sends.push({ from: o.wallet.address, to: tx.to, value: tx.value, kind: o.kind });
        if (dryRun) { await o.persist({ status: 'signed', hash: `0x${sends.length}`, nonce: sends.length, dryRun: true }); return { dryRun: true, hash: `0x${sends.length}` }; }
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xSECRETRAW', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async () => ({}),
    },
    advance: (ms) => { t += ms; },
  };
  attach(ctx, {
    setTimeoutFn: (fn, ms) => { const h = { fn, at: t + ms, live: true }; timers.push(h); return h; },
    clearTimeoutFn: (h) => { if (h) h.live = false; },
  });
  // Fire campaign timers in time order until none is left.
  ctx.drain = async () => {
    for (let i = 0; i < 500; i += 1) {
      const live = timers.filter((h) => h.live).sort((a, b) => a.at - b.at);
      if (!live.length) return;
      live[0].live = false;
      t = Math.max(t, live[0].at);
      await live[0].fn();
    }
    throw new Error('timers never ran out');
  };
  return ctx;
}

// funders, seeds generated through the routes; returns their public rows.
async function stock(base, { funders = 1, seeds = 3, backup = true } = {}) {
  const f = (await json(await post(base, '/season/wallets/generate', { role: 'funder', count: funders }))).wallets;
  const s = seeds ? (await json(await post(base, '/season/wallets/generate', { role: 'seed', count: seeds }))).wallets : [];
  if (backup) await json(await post(base, '/season/wallets/backup', { confirm: true, includeFunders: true }));
  return { f, s };
}

async function startCampaign(base, body) {
  const preview = await json(await post(base, '/season/campaigns/preview', body));
  return json(await post(base, '/season/campaigns', { name: 'run', ...body, seed: preview.seed }));
}

test('funders and seeds are the Season tab\'s own: other tabs neither list, create nor delete them', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { funders: 2, seeds: 30 });
    const w = await json(await get(base, '/season/wallets'));
    assert.equal(w.funders.length, 2);
    assert.equal(w.seeds.length, 30);
    assert.equal(w.funders[0].hype, (10n ** 18n).toString());
    assert.deepEqual([w.seeds[0].claimed, w.seeds[0].backedUp, w.seeds[0].fundedAt], [false, true, null]);
    assert.equal(w.planDefaults.amountMin, '0.05');
    assert.equal(w.minHours, 24);
    for (const scope of ['launch', 'transfer']) {
      const other = await json(await get(base, `/wallets?scope=${scope}`));
      assert.equal(other.dev, null);
      assert.deepEqual(other.wallets, []);
    }
    assert.equal((await post(base, '/wallets/generate', { role: 'seed', count: 1 })).status, 400);
    assert.match((await json(await del(base, `/wallets/${s[0].id}`), 400)).error, /Season tab wallet/);
    assert.match((await json(await post(base, '/season/wallets/generate', { role: 'bundle', count: 1 }), 400)).error, /"funder" or "seed"/);
    assert.match((await json(await post(base, '/season/wallets/import', { role: 'seed', privateKeys: [Wallet.createRandom().privateKey] }), 400)).error, /seed wallets are generated/);
    const imported = await json(await post(base, '/season/wallets/import', { privateKeys: [Wallet.createRandom().privateKey] }));
    assert.equal(imported.wallets[0].role, 'funder');
    // more than MAX_WALLETS seeds is fine: the cap is for bundle and destination wallets
    assert.ok(w.seeds.length > ctx.config.maxWallets);
    assert.equal((await json(await del(base, `/season/wallets/${f[1].id}`))).archived, true);
  });
});

test('a campaign starts only past every guard', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { seeds: 3, backup: false });
    const body = { funderId: f[0].id, params: PARAMS };
    const preview = await json(await post(base, '/season/campaigns/preview', body));
    assert.match(preview.seed, /^[0-9a-f]{32}$/);
    assert.equal(preview.count, 3);
    assert.equal(preview.feasible.ok, true);
    assert.equal(BigInt(preview.cost.totalWei), BigInt(preview.totalWei) + BigInt(preview.cost.feesWei) + BigInt(preview.cost.gasWei));
    assert.equal((await json(await get(base, '/season/campaigns'))).campaigns.length, 0, 'a preview writes nothing');

    const start = (extra) => post(base, '/season/campaigns', { name: 'run', seed: preview.seed, ...body, ...extra });
    assert.match((await json(await start(), 409)).error, /3 of the 3 wallet\(s\) have no key backup/);
    await json(await post(base, '/season/wallets/backup', { confirm: true }));
    assert.match((await json(await start({ name: ' ' }), 400)).error, /needs a name/);
    assert.match((await json(await start({ seed: undefined }), 400)).error, /seed is required/);
    assert.match((await json(await start({ seed: 'xyz' }), 400)).error, /32 hex/);
    assert.match((await json(await start({ funderId: s[0].id }), 400)).error, /one of your funding wallets/);
    assert.match((await json(await start({ kind: 'other' }), 400)).error, /season or split/);
    assert.match((await json(await start({ walletIds: [f[0].id] }), 400)).error, /not seed wallets/);
    assert.match((await json(await start({ params: { ...PARAMS, perDayMin: 5, perDayMax: 10 } }), 400)).error, /below the floor of 5/);
    assert.match((await json(await start({ params: { ...PARAMS, amountMin: '0.5', amountMax: '0.6' } }), 400)).error, /holds 1 HYPE and this campaign needs about/);
    assert.equal((await json(await get(base, '/season/campaigns'))).campaigns.length, 0);

    const { campaign } = await json(await start());
    assert.deepEqual([campaign.status, campaign.kind, campaign.pending, campaign.dryRun, campaign.seed], ['running', 'season', 3, false, preview.seed]);
    // the plan is the one previewed: regenerated on the server from the seed
    const full = (await json(await get(base, `/season/campaigns/${campaign.id}`))).campaign;
    assert.deepEqual(full.byDay, preview.byDay);
    assert.equal(full.totalWei, preview.totalWei);
    // the same funder cannot run a second, and the seeds are claimed
    await json(await post(base, '/season/wallets/generate', { role: 'seed', count: 1 }));
    await json(await post(base, '/season/wallets/backup', { confirm: true }));
    assert.match((await json(await start(), 409)).error, /already running campaign "run"/);
    assert.match((await json(await start({ walletIds: [s[0].id] }), 409)).error, /already claimed/);
  });
});

test('seeds are funded through Relay, age, and are then claimed into the Launch and Transfer tabs', async () => {
  const ks = wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { seeds: 4 });
    const { campaign } = await startCampaign(base, { funderId: f[0].id, params: PARAMS });
    await ctx.drain();
    const done = (await json(await get(base, `/season/campaigns/${campaign.id}`))).campaign;
    assert.equal(done.status, 'complete');
    assert.ok(done.transfers.every((t) => t.status === 'funded' && t.step && !('raw' in t.step)), 'signed bytes never leave the server');
    assert.equal(ctx.sends.length, 4);
    for (const send of ctx.sends) assert.equal(send.from, f[0].address);
    assert.deepEqual(new Set(ctx.quotes.map((q) => q.recipient)), new Set(s.map((w) => w.address)));

    // funded, but not aged: nothing to claim yet
    assert.equal((await json(await get(base, '/season/seasoned'))).count, 0);
    assert.match((await json(await post(base, '/season/seasoned/claim', { count: 1, to: 'launch' }), 409)).error, /no seed wallet is seasoned yet/);
    ctx.advance(25 * HOUR);
    const pool = await json(await get(base, '/season/seasoned'));
    assert.equal(pool.count, 4);
    // most aged first
    const order = pool.wallets.map((w) => Date.parse(w.fundedAt));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));

    // a withdrawn seed is never handed out
    await json(await post(base, '/season/seasoned/withdraw', { ids: [pool.wallets[0].id] }));
    assert.equal((await json(await get(base, '/season/seasoned'))).count, 3);
    assert.match((await json(await post(base, '/season/seasoned/withdraw', { ids: [f[0].id] }), 400)).error, /not seed wallets/);

    assert.match((await json(await post(base, '/season/seasoned/claim', { count: 1, to: 'elsewhere' }), 400)).error, /"launch" or "transfer"/);
    const toLaunch = await json(await post(base, '/season/seasoned/claim', { count: 2, to: 'launch' }));
    assert.deepEqual([toLaunch.claimed.length, toLaunch.available, toLaunch.shortfall], [2, 1, 0]);
    assert.deepEqual(toLaunch.claimed.map((w) => w.id), pool.wallets.slice(1, 3).map((w) => w.id));
    const toTransfer = await json(await post(base, '/season/seasoned/claim', { count: 3, to: 'transfer' }));
    assert.deepEqual([toTransfer.claimed.length, toTransfer.available, toTransfer.shortfall], [1, 0, 2]);
    assert.deepEqual(ks.walletsWithRole('bundle').map((w) => w.id).sort(), toLaunch.claimed.map((w) => w.id).sort());
    assert.equal(ks.walletsWithRole('dest').length, 1);
    assert.equal(ks.walletsWithRole('seed').length, 1);
    assert.equal((await json(await get(base, '/wallets?scope=launch'))).wallets.length, 2);

    // restore puts the withdrawn one back in the pool
    await json(await post(base, '/season/seasoned/restore', { ids: [pool.wallets[0].id] }));
    const after = await json(await get(base, '/season/seasoned'));
    assert.equal(after.count, 1);
    assert.equal(after.graduated.length, 3);
    assert.deepEqual(after.graduated.map((g) => g.to).sort(), ['launch', 'launch', 'transfer']);

    // the keys of handed-off wallets, and only of those
    const keys = await json(await post(base, '/season/handoffs/keys', { confirm: true, ids: after.graduated.map((g) => g.id) }));
    assert.equal(keys.count, 3);
    for (const k of keys.wallets) assert.equal(new Wallet(k.privateKey).address, k.address);
    assert.match((await json(await post(base, '/season/handoffs/keys', { confirm: true, ids: [pool.wallets[0].id] }), 400)).error, /not in the hand-off record/);
    assert.equal((await post(base, '/season/handoffs/keys', { ids: after.graduated.map((g) => g.id) })).status, 400);
  });
});

test('a claim never exceeds the other tab\'s wallet cap', async () => {
  const ks = wipe();
  const ctx = makeCtx();
  ctx.config.maxWallets = 3;
  await withServer(ctx, async (base) => {
    const { f } = await stock(base, { seeds: 4 });
    ks.generate(2, { role: 'bundle' });
    await startCampaign(base, { funderId: f[0].id, params: PARAMS });
    await ctx.drain();
    ctx.advance(25 * HOUR);
    assert.match((await json(await post(base, '/season/seasoned/claim', { count: 2, to: 'launch' }), 400)).error, /You have 2; there is room for 1/);
    assert.equal(ks.walletsWithRole('seed').length, 4);
    assert.equal((await json(await post(base, '/season/seasoned/claim', { count: 1, to: 'launch' }))).claimed.length, 1);
  });
});

test('a dry-run campaign funds nothing and yields nothing to claim', async () => {
  wipe();
  const ctx = makeCtx({ dryRun: true });
  await withServer(ctx, async (base) => {
    const { f } = await stock(base, { seeds: 2 });
    const { campaign } = await startCampaign(base, { funderId: f[0].id, params: PARAMS });
    assert.equal(campaign.dryRun, true);
    await ctx.drain();
    const view = (await json(await get(base, '/season/campaigns'))).campaigns[0];
    assert.deepEqual([view.status, view.simulated, view.funded], ['complete', 2, 0]);
    ctx.advance(48 * HOUR);
    assert.equal((await json(await get(base, '/season/seasoned'))).count, 0);
    const w = await json(await get(base, '/season/wallets'));
    assert.ok(w.seeds.every((x) => x.transferStatus === 'simulated' && x.fundedAt === null));
  });
});

test('pause, resume and cancel over HTTP', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f } = await stock(base, { seeds: 2 });
    const { campaign } = await startCampaign(base, { funderId: f[0].id, params: PARAMS });
    assert.equal((await json(await post(base, `/season/campaigns/${campaign.id}/pause`))).campaign.status, 'paused');
    assert.equal((await json(await post(base, `/season/campaigns/${campaign.id}/resume`))).campaign.status, 'running');
    assert.equal((await json(await post(base, `/season/campaigns/${campaign.id}/cancel`))).campaign.status, 'cancelled');
    assert.equal((await post(base, `/season/campaigns/${campaign.id}/resume`)).status, 409);
    assert.equal((await post(base, '/season/campaigns/nope/pause')).status, 404);
    assert.equal((await get(base, '/season/campaigns/nope')).status, 404);
    await ctx.drain();
    assert.equal(ctx.sends.length, 0);
  });
});

test('a batch starts one campaign per funder, each with its own seeds and schedule', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f } = await stock(base, { funders: 3, seeds: 5 });
    assert.equal((await post(base, '/season/campaigns/batch', { params: PARAMS, seedsPerFunder: 2, funderIds: [] })).status, 400);
    assert.equal((await post(base, '/season/campaigns/batch', { params: PARAMS, seedsPerFunder: 0 })).status, 400);
    const out = await json(await post(base, '/season/campaigns/batch', { params: PARAMS, seedsPerFunder: 2, name: 'Wave', funderIds: f.map((w) => w.id) }));
    assert.deepEqual(out.started.map((c) => c.name), ['Wave 1', 'Wave 2']);
    assert.equal(out.failed.length, 1);
    assert.match(out.failed[0].error, /only 1 unclaimed seed wallet\(s\) with a key backup are left/);
    assert.equal(out.unusedSeeds, 1);
    assert.notEqual(out.started[0].seed, out.started[1].seed);
    const all = (await json(await get(base, '/season/campaigns'))).campaigns;
    assert.deepEqual(new Set(all.map((c) => c.funderId)), new Set([f[0].id, f[1].id]));
    // with no list, only free funders that are not super-mains are used
    await json(await post(base, '/season/wallets/generate', { role: 'seed', count: 3 }));
    await json(await post(base, '/season/wallets/backup', { confirm: true }));
    const next = await json(await post(base, '/season/campaigns/batch', { params: PARAMS, seedsPerFunder: 2 }));
    assert.deepEqual(next.started.map((c) => c.funderId), [f[2].id]);
  });
});

test('a split pays other funders, claims no seed, and never pays its own source', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f } = await stock(base, { funders: 3, seeds: 0 });
    await json(await post(base, '/season/funders/super-main', { ids: [f[0].id] }));
    const body = { kind: 'split', funderId: f[0].id, params: PARAMS };
    assert.match((await json(await post(base, '/season/campaigns/preview', { ...body, walletIds: [f[0].id, f[1].id] }), 400)).error, /cannot pay its own source/);
    const { campaign } = await startCampaign(base, body);
    assert.deepEqual([campaign.kind, campaign.total], ['split', 2]);
    await ctx.drain();
    assert.deepEqual(new Set(ctx.quotes.map((q) => q.recipient)), new Set([f[1].address, f[2].address]));
    const w = await json(await get(base, '/season/wallets'));
    assert.deepEqual(w.funders.map((x) => [x.isSuperMain, x.isSplitSource]), [[true, true], [false, false], [false, false]]);
    // a funder can be paid again by another split
    const again = await startCampaign(base, body);
    assert.equal(again.campaign.kind, 'split');
  });
});

test('the funder sweep takes funders only: a request naming a seed is refused whole, before any chain read', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { funders: 3, seeds: 2 });
    await json(await post(base, '/season/funders/super-main', { ids: [f[0].id] }));
    const reads = () => ctx.read.calls.length;
    const before = reads();
    const sweepIt = (body) => post(base, '/season/sweep', { confirm: true, destinationId: f[0].id, route: 'direct', ...body });
    assert.match((await json(await sweepIt({ walletIds: [f[1].id, s[0].id] }), 400)).error, /seed wallets never are/);
    assert.match((await json(await sweepIt({ walletIds: [f[0].id] }), 400)).error, /cannot be swept/);
    assert.match((await json(await sweepIt({ walletIds: [f[1].id], destinationId: f[1].id }), 400)).error, /super-main funding wallets/);
    assert.match((await json(await sweepIt({ walletIds: [f[1].id], destinationId: s[0].id }), 400)).error, /super-main funding wallets/);
    assert.match((await json(await sweepIt({ walletIds: [f[1].id], confirm: false }), 400)).error, /confirm/);
    assert.match((await json(await sweepIt({ walletIds: [] }), 400)).error, /at least one funding wallet/);
    assert.equal(reads(), before, 'nothing was read from the chain for a refused sweep');
    assert.equal(ctx.sends.length, 0);
    assert.match((await json(await post(base, '/season/funders/super-main', { ids: [s[0].id] }), 400)).error, /not funding wallets/);

    const preview = await json(await get(base, `/season/sweep/preview?destinationId=${f[0].id}&route=direct`));
    assert.deepEqual(preview.wallets.map((w) => w.walletId), [f[1].id, f[2].id]);
    assert.ok(!preview.wallets.some((w) => s.some((x) => x.id === w.walletId)));

    const { job } = await json(await sweepIt({ walletIds: [f[1].id, f[2].id] }));
    assert.deepEqual([job.type, job.data.scope, job.data.sourceAddress], ['sweep', 'season', f[0].address]);
    await until(() => ['done', 'failed'].includes(ctx.jobs.get('default', job.id).status));
    assert.equal(ctx.jobs.get('default', job.id).status, 'done');
    assert.deepEqual(ctx.sends.map((x) => [x.from, x.to]), [[f[1].address, f[0].address], [f[2].address, f[0].address]]);
    // the generic resume route does not know this job
    assert.equal((await post(base, `/transfer/sweep/${job.id}/resume`)).status, 409);
  });
});

test('a saved sweep job that names a seed can never be resumed into signing for it', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { funders: 2, seeds: 1 });
    await json(await post(base, '/season/funders/super-main', { ids: [f[0].id] }));
    const job = ctx.jobs.create('default', 'sweep', { scope: 'season', sourceAddress: f[0].address, destinationId: f[0].id, walletIds: [s[0].id], tokens: [], dryRun: false });
    ctx.jobs.update('default', job.id, (j) => { j.status = 'failed'; });
    assert.match((await json(await post(base, `/season/sweep/${job.id}/resume`), 409)).error, /cannot be resumed.*seed wallets never are/);
    assert.equal(ctx.sends.length, 0);
    // and the keystore the job signs through refuses on its own
    const { sweepKeystore } = require('../season/sweep');
    const guarded = sweepKeystore(keystoreFor('default'), ctx.season.storeFor('default'));
    assert.throws(() => guarded.signer(s[0].id), /does not sign for it/);
    assert.throws(() => guarded.signer(f[0].id), /does not sign for it/, 'nor for the super-main');
    assert.equal(guarded.signer(f[1].id).address, f[1].address);
  });
});

test('a wallet that was ever a seed is never a sweep source, even as a funder', async () => {
  const ks = wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { funders: 2, seeds: 2 });
    await json(await post(base, '/season/funders/super-main', { ids: [f[0].id] }));
    await json(await post(base, '/season/seasoned/withdraw', { ids: [s[0].id] }));
    ks.setRole(s[0].id, 'funder'); // by hand: no route does this
    const preview = await json(await get(base, `/season/sweep/preview?destinationId=${f[0].id}`));
    assert.deepEqual(preview.wallets.map((w) => w.walletId), [f[1].id]);
    assert.equal((await post(base, '/season/sweep', { confirm: true, destinationId: f[0].id, walletIds: [s[0].id] })).status, 400);
  });
});

test('a funder with a live campaign is not swept, and a busy funder is left alone mid-run', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f } = await stock(base, { funders: 3, seeds: 2 });
    await json(await post(base, '/season/funders/super-main', { ids: [f[0].id] }));
    const { campaign } = await startCampaign(base, { funderId: f[1].id, params: PARAMS });
    const preview = await json(await get(base, `/season/sweep/preview?destinationId=${f[0].id}&route=relay`));
    assert.deepEqual(preview.wallets.map((w) => w.walletId), [f[2].id]);
    assert.match(preview.skipped[0].reason, /pays for campaign "run" \(running\)/);
    assert.match((await json(await post(base, '/season/sweep', { confirm: true, destinationId: f[0].id, walletIds: [f[1].id, f[2].id] }), 409)).error, /busy and cannot be swept now/);
    // paused and halted still count as busy; cancelled does not
    await json(await post(base, `/season/campaigns/${campaign.id}/pause`));
    assert.equal((await post(base, '/season/sweep', { confirm: true, destinationId: f[0].id, walletIds: [f[1].id] })).status, 409);
    assert.match((await json(await del(base, `/season/wallets/${f[1].id}`), 409)).error, /pays for campaign/);
    await json(await post(base, `/season/campaigns/${campaign.id}/cancel`));
    const { job } = await json(await post(base, '/season/sweep', { confirm: true, destinationId: f[0].id, walletIds: [f[1].id, f[2].id] }));
    assert.equal(job.data.relay, true);
    await until(() => ['done', 'failed'].includes(ctx.jobs.get('default', job.id).status));
    assert.equal(ctx.jobs.get('default', job.id).status, 'done');
    assert.deepEqual(ctx.sends.map((x) => x.from), [f[1].address, f[2].address]);
    assert.deepEqual(ctx.quotes.slice(-2).map((q) => [q.tradeType, q.recipient]), [['EXACT_INPUT', f[0].address], ['EXACT_INPUT', f[0].address]]);
  });
});

test('backups record exactly what was exported, and a seed that is owed a transfer cannot be deleted', async () => {
  wipe();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { f, s } = await stock(base, { funders: 1, seeds: 3, backup: false });
    assert.equal((await post(base, '/season/wallets/backup', {})).status, 400);
    const one = await json(await post(base, '/season/wallets/backup', { confirm: true, walletIds: [s[0].id, 'not-a-wallet'] }));
    assert.equal(one.count, 1);
    assert.equal(new Wallet(one.wallets[0].privateKey).address, s[0].address);
    assert.deepEqual(Object.keys(one.wallets[0]).sort(), ['address', 'createdAt', 'daysSinceFunded', 'fundedAt', 'id', 'label', 'privateKey', 'role']);
    let w = await json(await get(base, '/season/wallets'));
    assert.deepEqual(w.seeds.map((x) => x.backedUp), [true, false, false]);
    const fundersOnly = await json(await post(base, '/season/wallets/backup', { confirm: true, fundersOnly: true }));
    assert.deepEqual(fundersOnly.wallets.map((x) => x.role), ['funder']);
    assert.match((await json(await post(base, '/season/wallets/backup', { confirm: true, minAgeDays: 1 }), 400)).error, /no wallet matches/);
    await json(await post(base, '/season/wallets/backup', { confirm: true }));
    await startCampaign(base, { funderId: f[0].id, params: PARAMS });
    assert.match((await json(await del(base, `/season/wallets/${s[0].id}`), 409)).error, /still owes this wallet a transfer/);
    await ctx.drain();
    ctx.advance(49 * HOUR);
    const aged = await json(await post(base, '/season/wallets/backup', { confirm: true, minAgeDays: 2 }));
    assert.equal(aged.count, 3);
    assert.ok(aged.wallets.every((x) => x.daysSinceFunded === 2 && x.fundedAt));
    w = await json(await get(base, '/season/wallets'));
    assert.ok(w.seeds.every((x) => x.transferStatus === 'funded' && x.hoursSinceFunded >= 48));
    assert.equal((await del(base, '/season/wallets/nope')).status, 404);
  });
});
