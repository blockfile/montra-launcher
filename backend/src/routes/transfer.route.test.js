'use strict';
// The route of a fund and a sweep: direct, or through Relay. The launch scope offers both; the
// transfer scope's send is Relay only and its sweep direct only. A request that names no route gets
// what it always got, and a resume follows what the job recorded, never the request.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-transfer-route-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for transfer route';
process.env.API_KEY = 'k';
process.env.ADMIN_USERS = '';

const { getAddress } = require('ethers');
const { keystoreFor } = require('../wallets/keystore');
const { createJobStore } = require('../jobs/store');
const { createRunner } = require('../jobs/runner');
const { ERC20 } = require('../montra/abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');
const { withServer } = require('../../test/helpers/server');
const { fakeFetch } = require('../../test/helpers/fakeFetch');

const H = { 'content-type': 'application/json', 'x-api-key': 'k' };
const post = (base, p, body) => fetch(`${base}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
const until = async (fn) => { for (let i = 0; i < 200; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const NOW = 1_000_000_000_000;
const QUOTE = '0x00000000000000000000000000000000000000c2';
const OPEN = { ok: true, sends: { enabled: true, reason: null, retryAfter: null }, route: 'direct', reason: null };
const FEE = 464718758619680n;

function seed() {
  const ks = keystoreFor('default');
  for (const w of ks.list()) ks.remove(w.id);
  ks.generate(1, { role: 'dev' });
  ks.generate(2, { role: 'bundle' });
  ks.generate(1, { role: 'source' });
  ks.generate(2, { role: 'dest' });
  const one = (role) => ks.walletsWithRole(role)[0];
  return { ks, DEV: one('dev'), SRC: one('source'), B: ks.walletsWithRole('bundle'), D: ks.walletsWithRole('dest') };
}

// Relay: one deposit address per (payer, recipient) pair, every request filled at once. `quotes`
// collects what was asked, in order. EXACT_OUTPUT: the deposit is amount + fee and the amount
// arrives. EXACT_INPUT: the deposit is the amount and it arrives less the fee.
const depositFor = (user, recipient) => getAddress(`0x${(BigInt(user) ^ BigInt(recipient)).toString(16).padStart(40, '0')}`);
function fakeRelay() {
  const quotes = [];
  const fetchImpl = fakeFetch([
    (url, init) => {
      if (!url.startsWith('https://relay.test/quote/v2')) return undefined;
      const b = JSON.parse(init.body);
      quotes.push({ user: getAddress(b.user), recipient: getAddress(b.recipient), tradeType: b.tradeType, refundTo: getAddress(b.refundTo) });
      const requestId = `0x${String(quotes.length).padStart(64, '0')}`;
      const input = b.tradeType === 'EXACT_INPUT';
      const value = (input ? BigInt(b.amount) : BigInt(b.amount) + FEE).toString();
      const out = (input ? BigInt(b.amount) - FEE : BigInt(b.amount)).toString();
      const depositAddress = depositFor(b.user, b.recipient);
      return { json: {
        requestId,
        steps: [{ id: 'deposit', kind: 'transaction', requestId, depositAddress, items: [{ status: 'incomplete', data: { from: b.user, to: depositAddress, data: '0x', value, chainId: 99901, gas: '27300' } }] }],
        details: { sender: b.user, recipient: b.recipient, currencyIn: { amount: value }, currencyOut: { amount: out } },
      } };
    },
    (url) => (url.startsWith('https://relay.test/intents/status/v3') ? { json: { status: 'success', txHashes: [`0x${'f1'.repeat(32)}`] } } : undefined),
  ]);
  return { fetchImpl, quotes };
}

function makeCtx() {
  const jobs = createJobStore({ dir: fs.mkdtempSync(path.join(dir, 'jobs-')), now: () => NOW });
  const runner = createRunner({ store: jobs, now: () => NOW });
  const sends = [];
  const relay = fakeRelay();
  return {
    sends,
    relayQuotes: relay.quotes,
    fetchImpl: relay.fetchImpl,
    sleep: async () => {},
    config: { dryRun: true, chainId: 99901, apiKey: 'k', maxWallets: 25, relayApiUrl: 'https://relay.test' },
    now: () => NOW,
    rpcHealth: async () => OPEN,
    jobs,
    runner,
    montra: { addresses: async () => ({ router: '0x00000000000000000000000000000000000000d1' }) },
    read: fakeRpc({
      eth_getBalance: () => '0xde0b6b3a7640000', // 1 HYPE
      eth_estimateGas: () => '0x186a0',
      eth_getBlockByNumber: () => ({ number: '0x10', timestamp: '0x5f5e100', baseFeePerGas: '0x5' }),
      eth_getTransactionReceipt: () => null,
      eth_getTransactionByHash: () => null,
      eth_getTransactionCount: () => '0x0',
      eth_call: ethCallHandler({ [QUOTE]: { iface: ERC20, fns: { decimals: () => [6], balanceOf: () => [5n], allowance: () => [0n] } } }),
    }),
    sender: {
      send: async (o) => {
        const tx = typeof o.tx === 'function' ? o.tx({ maxFeePerGas: 10n }) : o.tx;
        sends.push({ from: o.wallet.address, to: tx.to, value: tx.value, kind: o.kind });
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xSECRETRAW', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async () => ({}),
    },
  };
}

const done = (ctx, id) => until(() => ['done', 'failed'].includes(ctx.jobs.get('default', id).status));

test('launch fund, route relay: the dev wallet pays one Relay deposit per bundle wallet, and no router approval is planned', async () => {
  const { DEV, B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { route: 'relay', targets: [{ walletId: B[0].id, hype: '0.05' }, { walletId: B[1].id, hype: '0.1' }] });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.deepEqual([job.data.scope, job.data.relay, job.data.approveQuote, job.data.sourceAddress], ['launch', true, false, DEV.address]);
    await done(ctx, job.id);
    assert.equal(ctx.jobs.get('default', job.id).status, 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to, s.kind]), [
      [DEV.address, depositFor(DEV.address, B[0].address), 'transfer'],
      [DEV.address, depositFor(DEV.address, B[1].address), 'transfer'],
    ]);
    assert.deepEqual(ctx.relayQuotes, [
      { user: DEV.address, recipient: B[0].address, tradeType: 'EXACT_OUTPUT', refundTo: DEV.address },
      { user: DEV.address, recipient: B[1].address, tradeType: 'EXACT_OUTPUT', refundTo: DEV.address },
    ]);
  });
});

test('launch fund with no route, or route direct, stays a direct transfer from the dev wallet', async () => {
  for (const route of [undefined, 'direct']) {
    const { DEV, B } = seed();
    const ctx = makeCtx();
    await withServer(ctx, async (base) => {
      const { job } = await (await post(base, '/api/transfer/fund', { ...(route ? { route } : {}), targets: [{ walletId: B[0].id, hype: '0.05' }] })).json();
      assert.equal(job.data.relay, false);
      await done(ctx, job.id);
      assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[DEV.address, B[0].address]]);
      assert.equal(ctx.relayQuotes.length, 0);
    });
  }
});

test('launch fund, route relay, with an ERC-20 quote is a 400 and starts nothing', async () => {
  const { B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { route: 'relay', quote: QUOTE, targets: [{ walletId: B[0].id, hype: '0.05', quote: '1' }] });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /Relay moves HYPE only; with an ERC-20 quote, fund the wallets directly/);
    assert.equal(ctx.jobs.list('default', { limit: Infinity }).length, 0);
  });
});

test('a route that is not a route, or one the scope does not offer, is a 400', async () => {
  const { B, D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const cases = [
      ['/api/transfer/fund', { route: 'bogus', targets: [{ walletId: B[0].id, hype: '1' }] }, /route must be "direct" or "relay" \(got "bogus"\)/],
      ['/api/transfer/fund', { scope: 'transfer', route: 'direct', targets: [{ walletId: D[0].id, hype: '1' }] }, /transfer scope's send goes through Relay only/],
      ['/api/transfer/sweep', { route: 'bogus', walletIds: [B[0].id] }, /route must be "direct" or "relay"/],
      ['/api/transfer/sweep', { scope: 'transfer', route: 'relay', walletIds: [D[0].id] }, /transfer scope's sweep does not go through Relay/],
    ];
    for (const [url, body, pattern] of cases) {
      const r = await post(base, url, body);
      assert.equal(r.status, 400, url);
      assert.match((await r.json()).error, pattern);
    }
    assert.equal(ctx.jobs.list('default', { limit: Infinity }).length, 0);
    assert.equal(ctx.sends.length, 0);
  });
});

test('the transfer scope keeps its routes when it names them or names none', async () => {
  const { SRC, D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    for (const route of [undefined, 'relay']) {
      const { job } = await (await post(base, '/api/transfer/fund', { scope: 'transfer', ...(route ? { route } : {}), targets: [{ walletId: D[0].id, hype: '0.05' }] })).json();
      assert.equal(job.data.relay, true);
      await done(ctx, job.id);
    }
    const { job } = await (await post(base, '/api/transfer/sweep', { scope: 'transfer', route: 'direct', walletIds: [D[0].id] })).json();
    assert.equal(job.data.relay, undefined);
    await done(ctx, job.id);
    assert.deepEqual(ctx.sends.at(-1).to, SRC.address);
  });
});

test('launch sweep, route relay: each bundle wallet pays a Relay deposit, the dev wallet is the recipient, refunds go to the wallet', async () => {
  const { DEV, B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/sweep', { route: 'relay', walletIds: [B[0].id, B[1].id] });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.deepEqual([job.data.scope, job.data.relay, job.data.sourceAddress], ['launch', true, DEV.address]);
    await done(ctx, job.id);
    const saved = ctx.jobs.get('default', job.id);
    assert.equal(saved.status, 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to, s.value]), B.map((w) => [w.address, depositFor(w.address, DEV.address), 10n ** 18n - 21000n * 10n * 2n]));
    assert.deepEqual(ctx.relayQuotes, B.map((w) => ({ user: w.address, recipient: DEV.address, tradeType: 'EXACT_INPUT', refundTo: w.address })));
    assert.deepEqual(Object.values(saved.data.relayResults).map((x) => x.status), ['success', 'success']);
  });
});

test('launch sweep with no route stays direct to the dev wallet', async () => {
  const { DEV, B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { job } = await (await post(base, '/api/transfer/sweep', { walletIds: [B[0].id] })).json();
    assert.equal(job.data.relay, undefined);
    await done(ctx, job.id);
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[B[0].address, DEV.address]]);
    assert.equal(ctx.relayQuotes.length, 0);
  });
});

test('a sweep resume follows the route the job recorded, whatever the request says', async () => {
  const { DEV, B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const relayJob = ctx.jobs.create('default', 'sweep', { scope: 'launch', sourceAddress: DEV.address, walletIds: [B[0].id], tokens: [], relay: true, dryRun: true });
    ctx.jobs.update('default', relayJob.id, (j) => { j.status = 'failed'; });
    let r = await post(base, `/api/transfer/sweep/${relayJob.id}/resume`, { route: 'direct' });
    assert.equal(r.status, 200);
    await done(ctx, relayJob.id);
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[B[0].address, depositFor(B[0].address, DEV.address)]]);

    const directJob = ctx.jobs.create('default', 'sweep', { scope: 'launch', sourceAddress: DEV.address, walletIds: [B[1].id], tokens: [], dryRun: true });
    ctx.jobs.update('default', directJob.id, (j) => { j.status = 'failed'; });
    r = await post(base, `/api/transfer/sweep/${directJob.id}/resume`, { route: 'relay' });
    assert.equal(r.status, 200);
    await done(ctx, directJob.id);
    assert.deepEqual(ctx.sends.at(-1), { from: B[1].address, to: DEV.address, value: 10n ** 18n - 21000n * 10n, kind: 'transfer' });
    assert.equal(ctx.relayQuotes.length, 1);
  });
});
