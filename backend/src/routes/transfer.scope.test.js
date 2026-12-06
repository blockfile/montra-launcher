'use strict';
// The money path in one scope: a transfer-scope fund signs from the SOURCE wallet and pays only
// destination wallets; a transfer-scope sweep pulls destination wallets back to the SOURCE; the
// runner lock and the pending-send guard cover the source, not the dev wallet; the daily budget
// counts the scope's source. A job saved before scopes existed has no data.scope and is a launch job.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-transfer-scope-'));
// Before config.js is first required: it reads process.env at load time.
process.env.KEYSTORE_PATH = path.join(dir, 'wallets.keystore.json');
process.env.HISTORY_PATH = path.join(dir, 'history.json');
process.env.USERS_PATH = path.join(dir, 'users.json');
process.env.DATA_DIR = dir;
process.env.KEYSTORE_PASSPHRASE = 'test passphrase for transfer scope';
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
const until = async (fn) => { for (let i = 0; i < 100; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const NOW = 1_000_000_000_000;
const HYPE0 = '0x0000000000000000000000000000000000000000';
const QUOTE = '0x00000000000000000000000000000000000000c2';
const OPEN = { ok: true, sends: { enabled: true, reason: null, retryAfter: null }, route: 'direct', reason: null };

// All four roles at once, fresh for every test.
function seed({ source = true, dev = true } = {}) {
  const ks = keystoreFor('default');
  for (const w of ks.list()) ks.remove(w.id);
  if (dev) ks.generate(1, { role: 'dev' });
  ks.generate(2, { role: 'bundle' });
  if (source) ks.generate(1, { role: 'source' });
  ks.generate(2, { role: 'dest' });
  const one = (role) => ks.walletsWithRole(role)[0];
  return {
    ks,
    DEV: dev ? one('dev') : null,
    SRC: source ? one('source') : null,
    B: ks.walletsWithRole('bundle'),
    D: ks.walletsWithRole('dest'),
  };
}

// Relay for the transfer scope's send: one deposit address per recipient (its hex reversed), and
// every request filled at once. `quotes` collects the recipients quoted, in order.
const depositFor = (recipient) => getAddress(`0x${recipient.slice(2).toLowerCase().split('').reverse().join('')}`);
function fakeRelay({ pending = [] } = {}) {
  const quotes = [];
  const fetchImpl = fakeFetch([
    (url, init) => {
      if (!url.startsWith('https://relay.test/quote/v2')) return undefined;
      const b = JSON.parse(init.body);
      quotes.push(getAddress(b.recipient));
      const requestId = `0x${String(quotes.length).padStart(64, '0')}`;
      const value = (BigInt(b.amount) + 464718758619680n).toString();
      const depositAddress = depositFor(b.recipient);
      return { json: {
        requestId,
        steps: [{ id: 'deposit', kind: 'transaction', requestId, depositAddress, items: [{ status: 'incomplete', data: { from: b.user, to: depositAddress, data: '0x', value, chainId: 99901, gas: '27300' } }] }],
        details: { sender: b.user, recipient: b.recipient, currencyIn: { amount: value }, currencyOut: { amount: b.amount } },
      } };
    },
    // A request id in `pending` is one Relay has not paid yet; every other is paid.
    (url) => {
      if (!url.startsWith('https://relay.test/intents/status/v3')) return undefined;
      const id = new URL(url).searchParams.get('requestId');
      return { json: pending.includes(id) ? { status: 'waiting', txHashes: [] } : { status: 'success', txHashes: [`0x${'f1'.repeat(32)}`] } };
    },
  ]);
  return { fetchImpl, quotes };
}

// balances: { address: wei } for the wallets that hold anything but 1 HYPE. pending: Relay request
// ids Relay has not paid yet.
function makeCtx({ count = 0, balances = {}, pending = [] } = {}) {
  const jobs = createJobStore({ dir: fs.mkdtempSync(path.join(dir, 'jobs-')), now: () => NOW });
  const inner = createRunner({ store: jobs, now: () => NOW });
  const sends = [];
  const starts = [];
  const relay = fakeRelay({ pending });
  return {
    sends,
    starts,
    relayQuotes: relay.quotes,
    fetchImpl: relay.fetchImpl,
    sleep: async () => {},
    config: { dryRun: true, chainId: 99901, apiKey: 'k', maxWallets: 25, relayApiUrl: 'https://relay.test' },
    now: () => NOW,
    rpcHealth: async () => OPEN,
    jobs,
    // The accounts the runner is asked to lock, as given, in order.
    runner: { ...inner, start: (o) => { starts.push(o.accounts.map((a) => getAddress(a))); return inner.start(o); } },
    montra: { addresses: async () => ({ router: '0x00000000000000000000000000000000000000d1' }) },
    read: fakeRpc({
      eth_getBalance: ([a]) => {
        const held = balances[getAddress(a)];
        return held === undefined ? '0xde0b6b3a7640000' : `0x${BigInt(held).toString(16)}`;
      },
      eth_estimateGas: () => '0x186a0',
      eth_getBlockByNumber: () => ({ number: '0x10', timestamp: '0x5f5e100', baseFeePerGas: '0x5' }),
      eth_getTransactionReceipt: () => null,
      eth_getTransactionByHash: () => null,
      eth_getTransactionCount: () => `0x${count.toString(16)}`,
      eth_call: ethCallHandler({ [QUOTE]: { iface: ERC20, fns: {
        decimals: () => [6],
        balanceOf: () => [5n],
        allowance: () => [0n],
      } } }),
    }),
    sender: {
      send: async (o) => {
        const tx = typeof o.tx === 'function' ? o.tx({ maxFeePerGas: 10n }) : o.tx;
        sends.push({ from: o.wallet.address, to: tx.to, kind: o.kind });
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xSECRETRAW', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async () => ({}),
    },
  };
}

const failedJob = (ctx, type, data) => {
  const job = ctx.jobs.create('default', type, { dryRun: true, ...data });
  ctx.jobs.update('default', job.id, (j) => { j.status = 'failed'; });
  return job;
};

test('transfer fund: job.data.scope is transfer, every deposit is signed by the SOURCE, and Relay is asked to pay the dest wallets', async () => {
  const { SRC, DEV, D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: D[0].id, hype: '0.05' }, { walletId: D[1].id, hype: '0.1' }] });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.equal(job.data.scope, 'transfer');
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.equal(job.data.relay, true);
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[SRC.address, depositFor(D[0].address)], [SRC.address, depositFor(D[1].address)]]);
    assert.deepEqual(ctx.relayQuotes, [D[0].address, D[1].address]);
    for (const s of Object.values(ctx.jobs.get('default', job.id).steps)) {
      assert.equal(s.from, SRC.address);
      assert.notEqual(s.from, DEV.address);
    }
    assert.deepEqual(ctx.starts, [[SRC.address, D[0].address, D[1].address]]);
  });
});

test('a launch fund (no scope in the body) still signs from the dev wallet and stores scope launch', async () => {
  const { DEV, B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { job } = await (await post(base, '/api/transfer/fund', { targets: [{ walletId: B[0].id, hype: '0.05' }] })).json();
    assert.equal(job.data.scope, 'launch');
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[DEV.address, B[0].address]]);
    assert.deepEqual(ctx.starts, [[DEV.address, B[0].address]]);
  });
});

test('each scope refuses the other scope wallets with a 400 naming the wallet id', async () => {
  const { B, D } = seed();
  await withServer(makeCtx(), async (base) => {
    let r = await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: B[0].id, hype: '1' }] });
    assert.equal(r.status, 400);
    let msg = (await r.json()).error;
    assert.ok(msg.includes(B[0].id), msg);
    assert.match(msg, /destination wallets/);

    r = await post(base, '/api/transfer/fund', { targets: [{ walletId: D[0].id, hype: '1' }] });
    assert.equal(r.status, 400);
    msg = (await r.json()).error;
    assert.ok(msg.includes(D[0].id), msg);
    assert.match(msg, /bundle wallets/);

    r = await post(base, '/api/transfer/fund', { scope: 'nope', targets: [{ walletId: D[0].id, hype: '1' }] });
    assert.equal(r.status, 400);
  });
});

test('transfer fund sends HYPE only: an ERC-20 quote (so never an approval) is a 400, and no job or send happens', async () => {
  const { D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const erc20 = await post(base, '/api/transfer/fund', { scope: 'transfer', quote: QUOTE, approveQuote: true, targets: [{ walletId: D[0].id, hype: '0.05', quote: '10' }] });
    assert.equal(erc20.status, 400);
    assert.match((await erc20.json()).error, /HYPE only/);
    assert.equal(ctx.jobs.list('default', { limit: Infinity }).length, 0);
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.relayQuotes.length, 0);
  });
});

test('transfer Top up goes through Relay too: each destination is sent only what it is missing, and one already full is skipped', async () => {
  const { SRC, D } = seed();
  const ctx = makeCtx({ balances: { [D[0].address]: 10n ** 17n, [D[1].address]: 10n ** 18n } }); // 0.1 and 1 HYPE
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { scope: 'transfer', mode: 'topup', targets: [{ walletId: D[0].id, hype: '0.5' }, { walletId: D[1].id, hype: '0.5' }] });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.relayQuotes, [D[0].address]);
    assert.deepEqual(ctx.sends.map((x) => [x.from, x.to]), [[SRC.address, depositFor(D[0].address)]]);
    const saved = ctx.jobs.get('default', job.id).data;
    assert.equal(saved.mode, 'topup');
    assert.deepEqual([saved.relayResults[D[0].id].amountWei, saved.relayResults[D[1].id].status], [(4n * 10n ** 17n).toString(), 'skipped']);
  });
});

// An earlier Relay send whose deposit for `wallet` landed, left waiting on Relay's fill.
const RID = `0x${'ab'.repeat(32)}`;
function unpaidJob(ctx, SRC, wallet) {
  const job = failedJob(ctx, 'fund', { scope: 'transfer', relay: true, quote: HYPE0, mode: 'exact', sourceAddress: SRC.address, approveQuote: false, targets: [{ walletId: wallet.id, address: wallet.address, hypeWei: '1000', quoteWei: '0' }] });
  ctx.jobs.update('default', job.id, (j) => {
    j.steps = { [`hype:${wallet.id}`]: { status: 'mined', hash: '0xdep', nonce: 0, raw: '0xraw', kind: 'transfer', from: SRC.address } };
    j.data.relayResults = { [wallet.id]: { walletId: wallet.id, address: wallet.address, amountWei: '1000', requestId: RID, status: 'deposited' } };
  });
  return job;
}

test('a new transfer send to a wallet Relay has not finished paying is a 409 that points to Resume, Exact or Top up; nothing is quoted or sent, and another wallet is not held up', async () => {
  const { SRC, D } = seed();
  const ctx = makeCtx({ pending: [RID] });
  const old = unpaidJob(ctx, SRC, D[0]);
  await withServer(ctx, async (base) => {
    for (const mode of ['exact', 'topup']) {
      const r = await post(base, '/api/transfer/fund', { scope: 'transfer', mode, targets: [{ walletId: D[1].id, hype: '0.05' }, { walletId: D[0].id, hype: '0.05' }] });
      assert.equal(r.status, 409, mode);
      const { error } = await r.json();
      assert.ok(error.includes(D[0].address) && error.includes(old.id) && /Resume/.test(error), error);
    }
    assert.equal(ctx.jobs.list('default', { limit: Infinity }).length, 1);
    assert.deepEqual([ctx.sends.length, ctx.relayQuotes.length], [0, 0]);

    assert.equal((await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: D[1].id, hype: '0.05' }] })).status, 200);
  });
});

test('once Relay reports the earlier request paid, a new send to that wallet goes ahead', async () => {
  const { SRC, D } = seed();
  const ctx = makeCtx(); // RID is not pending: Relay answers success
  unpaidJob(ctx, SRC, D[0]);
  await withServer(ctx, async (base) => {
    assert.equal((await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: D[0].id, hype: '0.05' }] })).status, 200);
  });
});

test('resume is refused while another job has an unfinished Relay payment to one of its wallets; the job holding that payment resumes', async () => {
  const { SRC, D } = seed();
  const ctx = makeCtx({ pending: [RID] });
  const holder = unpaidJob(ctx, SRC, D[0]);
  const later = failedJob(ctx, 'fund', { scope: 'transfer', relay: true, quote: HYPE0, mode: 'exact', sourceAddress: SRC.address, approveQuote: false, targets: [D[0], D[1]].map((w) => ({ walletId: w.id, address: w.address, hypeWei: '1000', quoteWei: '0' })) });
  await withServer(ctx, async (base) => {
    const r = await post(base, `/api/transfer/fund/${later.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.ok((await r.json()).error.includes(holder.id));
    assert.deepEqual([ctx.sends.length, ctx.relayQuotes.length, ctx.starts.length], [0, 0, 0]);

    assert.equal((await post(base, `/api/transfer/fund/${holder.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', holder.id).status !== 'running');
  });
});

test('launch fund with an ERC-20 quote and approveQuote true still approves, signed by the bundle wallet', async () => {
  const { DEV, B } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { job } = await (await post(base, '/api/transfer/fund', { quote: QUOTE, approveQuote: true, targets: [{ walletId: B[0].id, hype: '0.05', quote: '10' }] })).json();
    assert.equal(job.data.approveQuote, true);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.kind]), [[DEV.address, 'transfer'], [DEV.address, 'transfer'], [B[0].address, 'approval']]);
  });
});

test('transfer sweep: every transfer goes to the SOURCE address; a bundle id is a 400', async () => {
  const { SRC, DEV, B, D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    let r = await post(base, '/api/transfer/sweep', { scope: 'transfer', walletIds: [B[0].id] });
    assert.equal(r.status, 400);
    assert.ok((await r.json()).error.includes(B[0].id));
    r = await post(base, '/api/transfer/sweep', { walletIds: [D[0].id] });
    assert.equal(r.status, 400);

    r = await post(base, '/api/transfer/sweep', { scope: 'transfer', walletIds: [D[0].id, D[1].id], token: QUOTE });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    assert.equal(job.data.scope, 'transfer');
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [
      [D[0].address, getAddress(QUOTE)], [D[0].address, SRC.address],
      [D[1].address, getAddress(QUOTE)], [D[1].address, SRC.address],
    ]);
    assert.ok(ctx.sends.every((s) => s.to !== DEV.address));
    // The senders are the dest wallets; those are what the runner locks.
    assert.deepEqual(ctx.starts, [[D[0].address, D[1].address]]);
  });
});

test('resume: a transfer fund job signs from the SOURCE and locks the source, not the dev wallet', async () => {
  const { SRC, DEV, D } = seed();
  const ctx = makeCtx();
  const job = failedJob(ctx, 'fund', { scope: 'transfer', quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[0].address, hypeWei: '1000', quoteWei: '0' }] });
  await withServer(ctx, async (base) => {
    assert.equal((await post(base, `/api/transfer/fund/${job.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[SRC.address, D[0].address]]);
    assert.deepEqual(ctx.starts, [[SRC.address, D[0].address]]);
    assert.ok(!ctx.starts[0].includes(DEV.address));
  });
});

test('resume: a fund job saved with NO data.scope is a launch job and signs from the DEV wallet', async () => {
  const { SRC, DEV, B } = seed();
  const ctx = makeCtx();
  const job = failedJob(ctx, 'fund', { quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: B[0].id, address: B[0].address, hypeWei: '1000', quoteWei: '0' }] });
  assert.equal(job.data.scope, undefined);
  await withServer(ctx, async (base) => {
    // The request names a scope; the job's own (missing = launch) wins.
    assert.equal((await post(base, `/api/transfer/fund/${job.id}/resume`, { scope: 'transfer' })).status, 200);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[DEV.address, B[0].address]]);
    assert.deepEqual(ctx.starts, [[DEV.address, B[0].address]]);
    assert.ok(ctx.sends.every((s) => s.from !== SRC.address));
  });
});

test('resume: sweep jobs sweep to the scope source and lock the swept wallets; a scopeless one sweeps to dev', async () => {
  const { SRC, DEV, B, D } = seed();
  const ctx = makeCtx();
  const t = failedJob(ctx, 'sweep', { scope: 'transfer', walletIds: [D[0].id], tokens: [] });
  const l = failedJob(ctx, 'sweep', { walletIds: [B[0].id], tokens: [] });
  assert.equal(l.data.scope, undefined);
  await withServer(ctx, async (base) => {
    assert.equal((await post(base, `/api/transfer/sweep/${t.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', t.id).status === 'done');
    assert.equal((await post(base, `/api/transfer/sweep/${l.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', l.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[D[0].address, SRC.address], [B[0].address, DEV.address]]);
    assert.deepEqual(ctx.starts, [[D[0].address], [B[0].address]]);
  });
});

test('the pending-send guard watches the scope source: an earlier unconfirmed send from the source blocks a transfer fund, one from dev does not', async () => {
  const { SRC, DEV, D } = seed();
  const earlier = (ctx, from) => {
    const old = ctx.jobs.create('default', 'fund', { quote: HYPE0, mode: 'topup', targets: [], dryRun: true });
    ctx.jobs.update('default', old.id, (j) => { j.status = 'failed'; j.steps = { 'hype:x': { status: 'sent', raw: '0xOLD', hash: '0xold', nonce: 5, kind: 'transfer', from } }; });
  };
  const body = { scope: 'transfer', mode: 'exact', targets: [{ walletId: D[0].id, hype: '0.05' }] };

  const blocked = makeCtx({ count: 5 });
  earlier(blocked, SRC.address);
  await withServer(blocked, async (base) => {
    const r = await post(base, '/api/transfer/fund', body);
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /may still land or has not been recorded/);
    assert.equal(blocked.sends.length, 0);
  });

  const free = makeCtx({ count: 5 });
  earlier(free, DEV.address);
  await withServer(free, async (base) => {
    assert.equal((await post(base, '/api/transfer/fund', body)).status, 200);
  });
});

test('budget: a transfer scope counts only the source; the default counts only dev', async () => {
  const { SRC, DEV, D } = seed();
  const ctx = makeCtx();
  const job = ctx.jobs.create('default', 'fund', {});
  const H1 = 60 * 60 * 1000;
  ctx.jobs.update('default', job.id, (j) => {
    j.steps = {
      a: { status: 'mined', kind: 'transfer', from: SRC.address, minedAt: NOW - H1 },
      b: { status: 'mined', kind: 'approval', from: SRC.address.toLowerCase(), minedAt: NOW - 2 * H1 },
      c: { status: 'mined', kind: 'transfer', from: SRC.address, minedAt: NOW - 25 * H1 }, // too old
      d: { status: 'mined', kind: 'transfer', from: DEV.address, minedAt: NOW - H1 },
      e: { status: 'mined', kind: 'transfer', from: D[0].address, minedAt: NOW - H1 },
      f: { status: 'sent', kind: 'transfer', from: SRC.address, minedAt: NOW - H1 },
    };
  });
  await withServer(ctx, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/transfer/budget?scope=transfer`)).json(), { used: 2, limit: 600 });
    assert.deepEqual(await (await fetch(`${base}/api/transfer/budget`)).json(), { used: 1, limit: 600 });
    assert.equal((await fetch(`${base}/api/transfer/budget?scope=nope`)).status, 400);
  });
});

test('budget with no source wallet is a 404 "no source wallet yet"; with no dev wallet and no scope, 404 "no dev wallet yet"', async () => {
  seed({ source: false });
  await withServer(makeCtx(), async (base) => {
    const r = await fetch(`${base}/api/transfer/budget?scope=transfer`);
    assert.equal(r.status, 404);
    assert.match((await r.json()).error, /no source wallet yet/);
  });
  seed({ dev: false });
  await withServer(makeCtx(), async (base) => {
    const r = await fetch(`${base}/api/transfer/budget`);
    assert.equal(r.status, 404);
    assert.match((await r.json()).error, /no dev wallet yet/);
  });
});

test('a transfer fund with no source wallet is a 404 and creates no job', async () => {
  const { D } = seed({ source: false });
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: D[0].id, hype: '1' }] });
    assert.equal(r.status, 404);
    assert.match((await r.json()).error, /no source wallet yet/);
    assert.equal(ctx.jobs.list('default').length, 0);
  });
});

test('resume refuses (409) a hand-edited job that names a wallet outside its scope, and signs nothing', async () => {
  const { B, D } = seed();
  const ctx = makeCtx();
  const sweepJob = failedJob(ctx, 'sweep', { scope: 'transfer', walletIds: [D[0].id, B[0].id], tokens: [] });
  const fundJob = failedJob(ctx, 'fund', { scope: 'transfer', quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: B[0].id, address: B[0].address, hypeWei: '1000', quoteWei: '0' }] });
  await withServer(ctx, async (base) => {
    let r = await post(base, `/api/transfer/sweep/${sweepJob.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.ok((await r.json()).error.includes(B[0].id));
    r = await post(base, `/api/transfer/fund/${fundJob.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.ok((await r.json()).error.includes(B[0].id));
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.starts.length, 0);
    assert.equal(ctx.jobs.get('default', sweepJob.id).status, 'failed');
  });
});

test('resume refuses (409) a fund whose recorded target address differs from the keystore wallet', async () => {
  const { D } = seed();
  const ctx = makeCtx();
  const job = failedJob(ctx, 'fund', { scope: 'transfer', quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[1].address, hypeWei: '1000', quoteWei: '0' }] });
  await withServer(ctx, async (base) => {
    const r = await post(base, `/api/transfer/fund/${job.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.equal(ctx.sends.length, 0);
  });
});

test('a job whose wallet was deleted: the 409 names the wallet id and the restore command, and after the restore it resumes', async () => {
  const { ks, SRC, D } = seed();
  const ctx = makeCtx();
  const fundJob = failedJob(ctx, 'fund', { scope: 'transfer', quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[0].address, hypeWei: '1000', quoteWei: '0' }] });
  const sweepJob = failedJob(ctx, 'sweep', { scope: 'transfer', walletIds: [D[1].id], tokens: [] });
  ks.remove(D[0].id);
  ks.remove(D[1].id);
  await withServer(ctx, async (base) => {
    for (const [p, id] of [[`/api/transfer/fund/${fundJob.id}/resume`, D[0].id], [`/api/transfer/sweep/${sweepJob.id}/resume`, D[1].id]]) {
      const r = await post(base, p, {});
      assert.equal(r.status, 409);
      const msg = (await r.json()).error;
      assert.ok(msg.includes(id), msg);
      assert.ok(msg.includes(`npm run archive:restore -- ${id}`), msg);
      assert.match(msg, /comes back with the same id\), then Resume\./);
    }
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.starts.length, 0);

    // The way out the message gives: restore keeps the id, so the same job resumes.
    ks.restore(D[0].id);
    assert.equal((await post(base, `/api/transfer/fund/${fundJob.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', fundJob.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[SRC.address, D[0].address]]);
  });
});

test('pin: a scopeless (launch) fund job whose saved target is a DEST wallet is refused on resume: 409, nothing signed, nothing locked', async () => {
  const { D } = seed();
  const ctx = makeCtx();
  const job = failedJob(ctx, 'fund', { quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[0].address, hypeWei: '1000', quoteWei: '0' }] });
  assert.equal(job.data.scope, undefined);
  await withServer(ctx, async (base) => {
    const r = await post(base, `/api/transfer/fund/${job.id}/resume`, {});
    assert.equal(r.status, 409);
    const msg = (await r.json()).error;
    assert.ok(msg.includes(D[0].id), msg);
    assert.match(msg, /dest wallet, not one of your bundle wallets/);
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.starts.length, 0);
    assert.equal(ctx.runner.isRunning(job.id), false); // the runner holds no lock for it
    assert.equal(ctx.jobs.get('default', job.id).status, 'failed');
  });
});

test('pin: a scopeless (launch) sweep job naming a DEST wallet is refused on resume: 409, nothing signed, nothing locked', async () => {
  const { D } = seed();
  const ctx = makeCtx();
  const job = failedJob(ctx, 'sweep', { walletIds: [D[0].id], tokens: [] });
  assert.equal(job.data.scope, undefined);
  await withServer(ctx, async (base) => {
    const r = await post(base, `/api/transfer/sweep/${job.id}/resume`, {});
    assert.equal(r.status, 409);
    assert.ok((await r.json()).error.includes(D[0].id));
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.starts.length, 0);
    assert.equal(ctx.jobs.get('default', job.id).status, 'failed');
  });
});

test('a new fund or sweep job records the address of the source it was confirmed for', async () => {
  const { SRC, DEV, B, D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    let { job } = await (await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: D[0].id, hype: '0.05' }] })).json();
    assert.equal(job.data.sourceAddress, SRC.address);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    ({ job } = await (await post(base, '/api/transfer/fund', { targets: [{ walletId: B[0].id, hype: '0.05' }] })).json());
    assert.equal(job.data.sourceAddress, DEV.address);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    ({ job } = await (await post(base, '/api/transfer/sweep', { scope: 'transfer', walletIds: [D[1].id] })).json());
    assert.equal(job.data.sourceAddress, SRC.address);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
  });
});

test('resume refuses (409) a fund or sweep job whose source was replaced since it was created: nothing signed, nothing locked', async () => {
  const { ks, SRC, D } = seed();
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const { job: fund } = await (await post(base, '/api/transfer/fund', { scope: 'transfer', targets: [{ walletId: D[0].id, hype: '0.05' }] })).json();
    await until(() => ctx.jobs.get('default', fund.id).status === 'done');
    const { job: sweep } = await (await post(base, '/api/transfer/sweep', { scope: 'transfer', walletIds: [D[1].id] })).json();
    await until(() => ctx.jobs.get('default', sweep.id).status === 'done');
    for (const id of [fund.id, sweep.id]) ctx.jobs.update('default', id, (j) => { j.status = 'failed'; });
    const sent = ctx.sends.length;
    const started = ctx.starts.length;

    // The source is deleted and a new one generated in its place.
    ks.remove(SRC.id);
    const [NEW] = ks.generate(1, { role: 'source' });
    for (const p of [`/api/transfer/fund/${fund.id}/resume`, `/api/transfer/sweep/${sweep.id}/resume`]) {
      const r = await post(base, p, {});
      assert.equal(r.status, 409);
      assert.equal(
        (await r.json()).error,
        `this job was created for source ${SRC.address}; the current source is ${NEW.address}; it cannot be resumed`
      );
    }
    assert.equal(ctx.sends.length, sent);
    assert.equal(ctx.starts.length, started);
  });
});

test('a job saved without sourceAddress resumes as before, from the current source', async () => {
  const { ks, SRC, D } = seed();
  const ctx = makeCtx();
  const job = failedJob(ctx, 'fund', { scope: 'transfer', quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[0].address, hypeWei: '1000', quoteWei: '0' }] });
  assert.equal(job.data.sourceAddress, undefined);
  ks.remove(SRC.id);
  const [NEW] = ks.generate(1, { role: 'source' });
  await withServer(ctx, async (base) => {
    assert.equal((await post(base, `/api/transfer/fund/${job.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[NEW.address, D[0].address]]);
  });
});

test('a job whose recorded source is the current one resumes, whatever the case of the address', async () => {
  const { SRC, DEV, B, D } = seed();
  const ctx = makeCtx();
  const fund = failedJob(ctx, 'fund', { scope: 'transfer', sourceAddress: SRC.address.toLowerCase(), quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[0].address, hypeWei: '1000', quoteWei: '0' }] });
  const sweep = failedJob(ctx, 'sweep', { sourceAddress: DEV.address, walletIds: [B[0].id], tokens: [] });
  await withServer(ctx, async (base) => {
    assert.equal((await post(base, `/api/transfer/fund/${fund.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', fund.id).status === 'done');
    assert.equal((await post(base, `/api/transfer/sweep/${sweep.id}/resume`, {})).status, 200);
    await until(() => ctx.jobs.get('default', sweep.id).status === 'done');
    assert.deepEqual(ctx.sends.map((s) => [s.from, s.to]), [[SRC.address, D[0].address], [B[0].address, DEV.address]]);
  });
});

test('resume of a job that records an unknown scope is a 409, not a 400: the request was fine', async () => {
  const { D } = seed();
  const ctx = makeCtx();
  const fund = failedJob(ctx, 'fund', { scope: 'nope', quote: HYPE0, mode: 'exact', approveQuote: false, targets: [{ walletId: D[0].id, address: D[0].address, hypeWei: '1000', quoteWei: '0' }] });
  const sweep = failedJob(ctx, 'sweep', { scope: 'nope', walletIds: [D[0].id], tokens: [] });
  await withServer(ctx, async (base) => {
    for (const p of [`/api/transfer/fund/${fund.id}/resume`, `/api/transfer/sweep/${sweep.id}/resume`]) {
      const r = await post(base, p, {});
      assert.equal(r.status, 409);
      assert.match((await r.json()).error, /^this job records an unknown scope/);
    }
    assert.equal(ctx.sends.length, 0);
    assert.equal(ctx.starts.length, 0);
  });
});

test('a transfer fund to 24 destination wallets: the route takes them all, the job deposits once per wallet, and Relay is asked to pay each', async () => {
  const { ks, SRC } = seed();
  ks.generate(22, { role: 'dest' });
  const D = ks.walletsWithRole('dest');
  assert.equal(D.length, 24);
  const ctx = makeCtx();
  await withServer(ctx, async (base) => {
    const r = await post(base, '/api/transfer/fund', { scope: 'transfer', targets: D.map((w) => ({ walletId: w.id, hype: '0.01' })) });
    assert.equal(r.status, 200);
    const { job } = await r.json();
    await until(() => ctx.jobs.get('default', job.id).status === 'done');
    assert.deepEqual(ctx.sends.map((x) => [x.from, x.to]), D.map((w) => [SRC.address, depositFor(w.address)]));
    assert.deepEqual(ctx.relayQuotes, D.map((w) => w.address));
    assert.deepEqual(ctx.starts, [[SRC.address, ...D.map((w) => w.address)]]);
  });
});
