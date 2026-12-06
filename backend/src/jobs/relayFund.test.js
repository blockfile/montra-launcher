'use strict';
// The Transfer tab's send through Relay: the source pays one Relay deposit address per
// destination, and a Relay solver pays the destination the exact amount. These tests pin what
// keeps that from losing or double-paying money: the request is on record before anything is
// signed, Resume never re-quotes a deposit that may land, a deposit is done only once Relay
// reports the fill, and a deposit Relay asks for is checked before it is signed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, getAddress } = require('ethers');
const { runRelayFund, assertNoUnfinishedRelay } = require('./relayFund');
const { fakeFetch } = require('../../test/helpers/fakeFetch');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

const BASE = 'https://relay.test';
const ZERO = '0x0000000000000000000000000000000000000000';
const W = Array.from({ length: 24 }, (_, i) => `w${i + 1}`);
const keys = { src: new Wallet(`0x${'11'.repeat(32)}`), ...Object.fromEntries(W.map((w, i) => [w, new Wallet(`0x${(i + 2).toString(16).padStart(64, '0')}`)])) };
const SRC = keys.src.address;
const W1 = keys.w1.address;
const W2 = keys.w2.address;
const DEP = { w1: getAddress('0x0042f0d087c59427c74321f2cfdce1690696509d'), w2: getAddress('0x9f8e7d6c5b4a39281706f5e4d3c2b1a098765432'), ...Object.fromEntries(W.slice(2).map((w, i) => [w, getAddress(`0x${'de'.repeat(18)}${(i + 3).toString(16).padStart(4, '0')}`)])) };
const R = { w1: `0x${'a1'.repeat(32)}`, w2: `0x${'b2'.repeat(32)}`, ...Object.fromEntries(W.slice(2).map((w, i) => [w, `0x${(i + 3).toString(16).padStart(64, 'c')}`])) };
const E = (n) => BigInt(Math.round(Number(n) * 1e6)) * 10n ** 12n;
// Relay's relayer fee on a same-chain HYPE send, as quoted live on 2026-11-29 (0.01 and 1 HYPE alike).
const FEE = 464718758619680n;

const t = (walletId, hype) => ({ walletId, address: keys[walletId].address, hypeWei: E(hype).toString(), quoteWei: '0' });

// A POST /quote/v2 answer, as Relay gave it live for a same-chain HYPE send with useDepositAddress.
function v2Quote({ recipient, amount, requestId, depositAddress, value = amount + FEE, data = '0x', gas = '27300', to = depositAddress, from = SRC, chainId = 99901, outAmount = amount, outRecipient = recipient }) {
  const tx = { from, to, data, value: value.toString(), chainId, maxFeePerGas: '550000000', maxPriorityFeePerGas: '0' };
  if (gas !== null) tx.gas = gas;
  return {
    requestId,
    steps: [{
      id: 'deposit',
      action: 'Confirm transaction in your wallet',
      description: 'Depositing funds to the relayer to execute the swap for HYPE',
      kind: 'transaction',
      items: [{ status: 'incomplete', data: tx, check: { endpoint: `/intents/status/v3?requestId=${requestId}`, method: 'GET' } }],
      requestId,
      depositAddress,
    }],
    fees: { gas: { amount: '15018003000000' }, relayer: { amount: (value - amount).toString() }, app: { amount: '0' } },
    details: {
      operation: 'send',
      sender: from,
      recipient: outRecipient,
      currencyIn: { currency: { chainId: 99901, address: ZERO, symbol: 'HYPE', decimals: 18 }, amount: value.toString() },
      currencyOut: { currency: { chainId: 99901, address: ZERO, symbol: 'HYPE', decimals: 18 }, amount: outAmount.toString() },
    },
    protocol: { v2: {} },
  };
}

// The same quote in the POST /quote/v3 shape (Relay's migration guide): no items, the transaction on
// the step, the request id only at the top, and the deposit address an object.
function v3Quote(opts) {
  const q = v2Quote(opts);
  const [s] = q.steps;
  return {
    requestId: q.requestId,
    steps: [{
      id: s.id, action: s.action, description: s.description, kind: s.kind, status: 'incomplete',
      data: s.items[0].data, check: s.items[0].check,
      depositAddress: { address: s.depositAddress, type: 'strict', depositor: SRC, depositTxHash: null, recoveryAddress: SRC },
    }],
    fees: {},
    details: q.details,
    protocol: q.protocol,
  };
}

// A GET /intents/status/v3 answer.
const status = (value, extra = {}) => ({ status: value, inTxHashes: [], txHashes: [], updatedAt: 1, originChainId: 99901, destinationChainId: 99901, failReason: 'N/A', refundFailReason: 'N/A', revertReason: null, ...extra });
const FILL = Object.fromEntries(W.map((w, i) => [w, `0x${(i + 1).toString(16).padStart(64, 'f')}`]));
const success = (w) => status('success', { inTxHashes: [`0x${'d0'.repeat(32)}`], txHashes: [FILL[w]] });

const ok = (w, hype, extra = {}) => ({ json: v2Quote({ recipient: keys[w].address, amount: E(hype), requestId: R[w], depositAddress: DEP[w], ...extra }) });

// quotes: { recipient: [answer, ...] }, each used once. statuses: { requestId: [answer, ...] }, the last repeats.
function relay({ quotes, statuses, now }) {
  const calls = { quotes: [], statuses: [] };
  const fetchImpl = fakeFetch([
    (url, init) => {
      if (!url.startsWith(`${BASE}/quote/`)) return undefined;
      const body = JSON.parse(init.body);
      calls.quotes.push({ url, body, headers: init.headers, at: now() });
      const queue = quotes[getAddress(body.recipient)] || [];
      return queue.shift() || { status: 400, json: { message: `the test expected no quote for ${body.recipient}` } };
    },
    (url) => {
      const m = url.match(/^https:\/\/relay\.test\/intents\/status\/v3\?requestId=(0x[0-9a-f]+)$/i);
      if (!m) return undefined;
      calls.statuses.push(m[1]);
      const queue = statuses[m[1]] || [status('waiting')];
      const answer = queue.length > 1 ? queue.shift() : queue[0];
      return answer && answer.http ? answer.http : { json: answer }; // { http } is a raw response, e.g. a 500
    },
  ]);
  return { fetchImpl, calls };
}

function setup({ targets, mode = 'exact', balances = {}, readFails, steps = {}, relayResults, quotes = {}, statuses = {}, apiKey, dryRun = false, sendFails, config = {}, startAt = 0, stopWhen = () => false }) {
  let clock = startAt;
  const sends = [];
  const sleeps = [];
  const job = { id: 'j', data: { quote: ZERO, mode, scope: 'transfer', relay: true, sourceAddress: SRC, targets, dryRun }, steps, log: [] };
  if (relayResults) job.data.relayResults = relayResults;
  const handle = { get: () => job, update: (m) => m(job), shouldStop: () => stopWhen({ sleeps, clock }), log: (message) => job.log.push(message) };
  const { fetchImpl, calls } = relay({ quotes, statuses, now: () => clock });
  const ctx = {
    config: {
      chainId: 99901, dryRun, relayApiUrl: BASE, relayApiKey: apiKey,
      relayQuoteGapMs: 4000, relayQuoteRetries: 2, relayQuoteBackoffMs: 1000,
      relayMaxFeeBps: 100, relayMaxFeeWei: E('0.002'),
      relayStatusPollMs: 3000, relayStatusTimeoutMs: 9000, relayWalletsPerMin: 4,
      ...config,
    },
    fetchImpl,
    // What each destination holds now, for Top up (anything not listed holds nothing).
    read: fakeRpc({
      eth_getBalance: ([address]) => {
        if (readFails) throw readFails;
        return `0x${(balances[getAddress(address)] || 0n).toString(16)}`;
      },
    }),
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    sender: {
      send: async (o) => {
        sends.push({ from: o.wallet.address, tx: o.tx, kind: o.kind, recordAtSend: structuredClone(job.data.relayResults || {}) });
        if (sendFails) throw sendFails;
        const hash = `0x${sends.length}`;
        if (dryRun) {
          await o.persist({ status: 'signed', hash, nonce: sends.length, dryRun: true });
          return { dryRun: true, hash, nonce: sends.length };
        }
        await o.persist({ status: 'mined', hash, nonce: sends.length, raw: '0xraw', receipt: { blockNumber: '0x1', gasUsed: '0x6aa4' } });
        return { hash };
      },
      resend: async (o) => {
        sends.push({ from: o.address, resent: true, raw: o.raw, kind: o.kind });
        await o.persist({ status: 'mined', hash: o.hash, nonce: o.nonce, raw: o.raw, receipt: { blockNumber: '0x1', gasUsed: '0x6aa4' } });
        return { hash: o.hash };
      },
    },
  };
  const keystore = { signer: (id) => keys[id] };
  return { ctx, job, sends, sleeps, calls, statuses, reads: ctx.read.calls, run: () => runRelayFund(ctx, handle, { keystore, scope: { source: 'src' } }) };
}

const record = (w, extra) => ({ walletId: w, address: keys[w].address, amountWei: E('0.05').toString(), depositWei: (E('0.05') + FEE).toString(), requestId: R[w], depositAddress: DEP[w], ...extra });

test('pays each destination through its own Relay deposit address, signed by the source', async () => {
  const s = setup({
    targets: [t('w1', '0.05'), t('w2', '0.1')],
    quotes: { [W1]: [ok('w1', '0.05')], [W2]: [ok('w2', '0.1')] },
    statuses: { [R.w1]: [success('w1')], [R.w2]: [success('w2')] },
  });
  await s.run();
  assert.deepEqual(s.sends.map((x) => [x.from, x.tx.to, x.tx.value, x.tx.data, x.tx.gasLimit, x.kind]), [
    [SRC, DEP.w1, E('0.05') + FEE, '0x', 27300n, 'transfer'],
    [SRC, DEP.w2, E('0.1') + FEE, '0x', 27300n, 'transfer'],
  ]);
  assert.equal(s.calls.quotes[0].url, `${BASE}/quote/v2`);
  assert.deepEqual(s.calls.quotes[0].body, {
    user: SRC, recipient: W1, originChainId: 99901, destinationChainId: 99901, originCurrency: ZERO, destinationCurrency: ZERO,
    amount: '50000000000000000', tradeType: 'EXACT_OUTPUT', useDepositAddress: true, strict: true, refundTo: SRC,
  });
  const r = s.job.data.relayResults;
  assert.deepEqual([r.w1.address, r.w1.requestId, r.w1.depositAddress, r.w1.status, r.w1.fillTxHashes], [W1, R.w1, DEP.w1, 'success', [FILL.w1]]);
  assert.deepEqual([r.w2.address, r.w2.requestId, r.w2.depositAddress, r.w2.status, r.w2.fillTxHashes], [W2, R.w2, DEP.w2, 'success', [FILL.w2]]);
});

test('a deposit counts only once Relay reports the fill: waiting, a failure Relay can still retry, pending, and a success with no fill hash yet are polled through', async () => {
  const s = setup({
    targets: [t('w1', '0.05')],
    quotes: { [W1]: [ok('w1', '0.05')] },
    statuses: { [R.w1]: [status('waiting'), status('failure'), status('pending'), status('success'), success('w1')] },
    config: { relayStatusTimeoutMs: 30000 },
  });
  await s.run();
  assert.deepEqual(s.calls.statuses, [R.w1, R.w1, R.w1, R.w1, R.w1]);
  assert.deepEqual(s.sleeps, [3000, 3000, 3000, 3000]);
  assert.equal(s.job.data.relayResults.w1.status, 'success');
});

test('a refunded deposit fails the job, and no later wallet is quoted or paid', async () => {
  const s = setup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    quotes: { [W1]: [ok('w1', '0.05')], [W2]: [ok('w2', '0.05')] },
    statuses: { [R.w1]: [status('refund')] },
  });
  await assert.rejects(s.run(), (err) => /refund/i.test(err.message) && err.message.includes(W1));
  assert.equal(s.sends.length, 1);
  assert.deepEqual(s.calls.quotes.map((q) => q.body.recipient), [W1]);
  assert.equal(s.job.data.relayResults.w1.status, 'refund');
});

test('a failure Relay cannot refund fails the job and names the request', async () => {
  const s = setup({
    targets: [t('w1', '0.05')],
    quotes: { [W1]: [ok('w1', '0.05')] },
    statuses: { [R.w1]: [status('failure', { failReason: 'SOLVER_CAPACITY_EXCEEDED', refundFailReason: 'REFUND_FAILED' })] },
  });
  await assert.rejects(s.run(), (err) => err.message.includes(R.w1));
  assert.equal(s.job.data.relayResults.w1.status, 'failure');
});

test('a delivery still unfinished at the timeout fails the job; Resume checks again and pays nothing twice', async () => {
  const s = setup({
    targets: [t('w1', '0.05')],
    quotes: { [W1]: [ok('w1', '0.05')] },
    statuses: { [R.w1]: [status('pending')] },
  });
  await assert.rejects(s.run(), /Resume/);
  assert.equal(s.calls.statuses.length, 3); // 9000 ms at 3000 ms
  s.statuses[R.w1].splice(0, Infinity, success('w1'));
  await s.run();
  assert.equal(s.sends.length, 1);
  assert.equal(s.calls.quotes.length, 1);
  assert.equal(s.job.data.relayResults.w1.status, 'success');
});

test('resume: a mined deposit is never quoted again, and its Relay record is kept', async () => {
  const s = setup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    steps: { 'hype:w1': { status: 'mined', hash: '0xold', nonce: 0, kind: 'transfer', from: SRC } },
    relayResults: { w1: record('w1', { hash: '0xold', status: 'deposited' }) },
    quotes: { [W2]: [ok('w2', '0.05')] },
    statuses: { [R.w1]: [success('w1')], [R.w2]: [success('w2')] },
  });
  await s.run();
  assert.deepEqual(s.calls.quotes.map((q) => q.body.recipient), [W2]);
  assert.deepEqual(s.sends.map((x) => x.tx.to), [DEP.w2]);
  assert.deepEqual([s.job.data.relayResults.w1.requestId, s.job.data.relayResults.w1.status], [R.w1, 'success']);
});

test('resume: a deposit left signed is resent with its own bytes, and keeps the request it was quoted for', async () => {
  const s = setup({
    targets: [t('w1', '0.05')],
    steps: { 'hype:w1': { status: 'sent', raw: '0xraw0', hash: '0xh0', nonce: 4, kind: 'transfer', from: SRC } },
    relayResults: { w1: record('w1', { status: 'quoted' }) },
    statuses: { [R.w1]: [success('w1')] },
  });
  await s.run();
  assert.deepEqual(s.sends, [{ from: SRC, resent: true, raw: '0xraw0', kind: 'transfer' }]);
  assert.equal(s.calls.quotes.length, 0);
  assert.deepEqual([s.job.data.relayResults.w1.requestId, s.job.data.relayResults.w1.status], [R.w1, 'success']);
});

test('resume after a refund skips that wallet, pays the rest, and still fails naming it', async () => {
  const s = setup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    steps: { 'hype:w1': { status: 'mined', hash: '0xold', nonce: 0, kind: 'transfer', from: SRC } },
    relayResults: { w1: record('w1', { hash: '0xold', status: 'refund' }) },
    quotes: { [W2]: [ok('w2', '0.05')] },
    statuses: { [R.w2]: [success('w2')] },
  });
  await assert.rejects(s.run(), (err) => /refund/i.test(err.message) && err.message.includes(W1));
  assert.deepEqual(s.sends.map((x) => x.tx.to), [DEP.w2]);
  assert.equal(s.calls.statuses.includes(R.w1), false);
  assert.equal(s.job.data.relayResults.w2.status, 'success');
});

test('the Relay request is on record before the deposit is signed', async () => {
  const s = setup({ targets: [t('w1', '0.05')], quotes: { [W1]: [ok('w1', '0.05')] }, statuses: { [R.w1]: [success('w1')] } });
  await s.run();
  const atSend = s.sends[0].recordAtSend.w1;
  assert.deepEqual([atSend.requestId, atSend.depositAddress, atSend.depositWei], [R.w1, DEP.w1, (E('0.05') + FEE).toString()]);
});

test('a send that fails stops the job: the next wallet is neither quoted nor paid', async () => {
  const unconfirmed = Object.assign(new Error('No receipt yet for 0x1: timeout. It may still land; resume through resend.'), { name: 'SendError', action: 'unconfirmed', maybeSent: true });
  const s = setup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    quotes: { [W1]: [ok('w1', '0.05')], [W2]: [ok('w2', '0.05')] },
    sendFails: unconfirmed,
  });
  await assert.rejects(s.run(), /No receipt yet/);
  assert.deepEqual(s.calls.quotes.map((q) => q.body.recipient), [W1]);
});

test('the deposit Relay asks for is checked before anything is signed', async () => {
  const OTHER = getAddress(`0x${'77'.repeat(20)}`);
  const refused = [
    ['a fee above 1% of a large amount', '10', { value: E('10') + E('0.15') }, /fee/i],
    ['a fee above the 0.002 HYPE floor on a small amount', '0.001', { value: E('0.001') + E('0.0021') }, /fee/i],
    ['calldata on the deposit', '0.05', { data: '0xa9059cbb' }, /plain transfer/i],
    ['a deposit to another address than the deposit address', '0.05', { to: OTHER }, /deposit address/i],
    ['a quote for another recipient', '0.05', { outRecipient: W2 }, /recipient/i],
    ['a quote that delivers another amount', '0.05', { outAmount: E('0.04') }, /amount/i],
    ['a deposit from another sender', '0.05', { from: W2 }, /sender/i],
    ['a deposit on another chain', '0.05', { chainId: 1 }, /chain/i],
  ];
  for (const [name, hype, extra, why] of refused) {
    const s = setup({ targets: [t('w1', hype)], quotes: { [W1]: [ok('w1', hype, extra)] } });
    await assert.rejects(s.run(), why, name);
    assert.equal(s.sends.length, 0, name);
  }
  const allowed = [
    ['a fee of exactly 1% of a large amount', '10', E('0.1')],
    ['a fee of exactly the floor on a small amount', '0.001', E('0.002')],
  ];
  for (const [name, hype, fee] of allowed) {
    const s = setup({ targets: [t('w1', hype)], quotes: { [W1]: [ok('w1', hype, { value: E(hype) + fee })] }, statuses: { [R.w1]: [success('w1')] } });
    await s.run();
    assert.equal(s.sends[0].tx.value, E(hype) + fee, name);
  }
});

test('a deposit with no gas from Relay is sent with the 21000 of a plain transfer', async () => {
  const s = setup({ targets: [t('w1', '0.05')], quotes: { [W1]: [ok('w1', '0.05', { gas: null })] }, statuses: { [R.w1]: [success('w1')] } });
  await s.run();
  assert.equal(s.sends[0].tx.gasLimit, 21000n);
});

test('a rate-limited or failing Relay quote is retried with backoff', async () => {
  const s = setup({
    targets: [t('w1', '0.05')],
    quotes: { [W1]: [{ status: 429, json: { message: 'Too many requests' } }, { status: 502, json: { message: 'Bad gateway' } }, ok('w1', '0.05')] },
    statuses: { [R.w1]: [success('w1')] },
  });
  await s.run();
  assert.equal(s.calls.quotes.length, 3);
  assert.deepEqual(s.sleeps, [1000, 2000]);
  assert.equal(s.sends.length, 1);
});

test('a refused Relay quote is not retried, whatever digits its message holds', async () => {
  const s = setup({ targets: [t('w1', '0.05')], quotes: { [W1]: [{ status: 400, json: { message: 'Amount 500000 is below the minimum' } }] } });
  await assert.rejects(s.run(), /500000/);
  assert.equal(s.calls.quotes.length, 1);
  assert.equal(s.sends.length, 0);
});

test('dry run: the deposit is only signed, and no delivery is awaited', async () => {
  const s = setup({ dryRun: true, targets: [t('w1', '0.05')], quotes: { [W1]: [ok('w1', '0.05')] } });
  await s.run();
  assert.equal(s.sends.length, 1);
  assert.equal(s.calls.statuses.length, 0);
  assert.equal(s.job.data.relayResults.w1.status, 'dry-run');
});

test('with an API key, quotes go to /quote/v3 with the key, and its response shape is read the same way', async () => {
  const s = setup({
    apiKey: 'rk',
    targets: [t('w1', '0.05')],
    quotes: { [W1]: [{ json: v3Quote({ recipient: W1, amount: E('0.05'), requestId: R.w1, depositAddress: DEP.w1 }) }] },
    statuses: { [R.w1]: [success('w1')] },
  });
  await s.run();
  assert.equal(s.calls.quotes[0].url, `${BASE}/quote/v3`);
  assert.equal(s.calls.quotes[0].headers['x-api-key'], 'rk');
  assert.deepEqual([s.sends[0].tx.to, s.sends[0].tx.value, s.sends[0].tx.gasLimit], [DEP.w1, E('0.05') + FEE, 27300n]);
  assert.deepEqual([s.job.data.relayResults.w1.requestId, s.job.data.relayResults.w1.depositAddress], [R.w1, DEP.w1]);
});

test('quotes are spaced by the quote gap, and a wallet already paid costs no wait', async () => {
  const two = setup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    quotes: { [W1]: [ok('w1', '0.05')], [W2]: [ok('w2', '0.05')] },
    statuses: { [R.w1]: [success('w1')], [R.w2]: [success('w2')] },
  });
  await two.run();
  assert.deepEqual(two.sleeps, [4000]);

  const resumed = setup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    steps: { 'hype:w1': { status: 'mined', hash: '0xold', nonce: 0, kind: 'transfer', from: SRC } },
    relayResults: { w1: record('w1', { hash: '0xold', status: 'success' }) },
    quotes: { [W2]: [ok('w2', '0.05')] },
    statuses: { [R.w2]: [success('w2')] },
  });
  await resumed.run();
  assert.deepEqual(resumed.sleeps, []);
  assert.equal(resumed.calls.statuses.includes(R.w1), false);
});

// Relay rate-limits its quote API. Each wallet costs one quote, so pacing is counted in wallets.
const many = (n) => ({
  targets: W.slice(0, n).map((w) => t(w, '0.05')),
  quotes: Object.fromEntries(W.slice(0, n).map((w) => [keys[w].address, [ok(w, '0.05')]])),
  statuses: Object.fromEntries(W.slice(0, n).map((w) => [R[w], [success(w)]])),
});
const six = () => many(6);

test('at most RELAY_WALLETS_PER_MIN wallets are quoted in any minute: the fifth waits until a minute after the first', async () => {
  const s = setup(six());
  await s.run();
  // 4 s apart while under the cap; the fifth waits for the first to leave the minute; the sixth for the second.
  assert.deepEqual(s.calls.quotes.map((q) => q.at), [0, 4000, 8000, 12000, 60000, 64000]);
  assert.equal(s.sends.length, 6);
});

test('the cap counts the quotes a resumed job made before, so Resume cannot burst past it', async () => {
  const done = (w, quotedAt) => record(w, { hash: '0xold', status: 'success', quotedAt });
  const job = six();
  const s = setup({
    ...job,
    startAt: 20000,
    steps: Object.fromEntries(['w1', 'w2', 'w3', 'w4'].map((w, i) => [`hype:${w}`, { status: 'mined', hash: '0xold', nonce: i, kind: 'transfer', from: SRC }])),
    relayResults: { w1: done('w1', 0), w2: done('w2', 4000), w3: done('w3', 8000), w4: done('w4', 12000) },
  });
  await s.run();
  assert.deepEqual(s.calls.quotes.map((q) => [q.body.recipient, q.at]), [[keys.w5.address, 60000], [keys.w6.address, 64000]]);
  assert.deepEqual([s.job.data.relayResults.w5.quotedAt, s.job.data.relayResults.w6.quotedAt], [60000, 64000]);
});

test('a stop pressed while the job waits for the minute quotes nothing more', async () => {
  const s = setup({ ...six(), stopWhen: ({ sleeps }) => sleeps.some((ms) => ms > 4000) });
  await s.run();
  assert.equal(s.calls.quotes.length, 4);
  assert.equal(s.sends.length, 4);
});

test('10 and 24 wallets: each is quoted once, in order, paid once through its own deposit address, and never more than 4 quotes fall in a minute', async () => {
  // Groups of 4, a minute apart, 4 s between the wallets of a group: the last quote of 10 wallets is
  // at 2 min 4 s, of 24 at 5 min 12 s.
  for (const [n, lastAt] of [[10, 124000], [24, 312000]]) {
    const s = setup(many(n));
    await s.run();
    const at = s.calls.quotes.map((q) => q.at);
    assert.deepEqual(s.calls.quotes.map((q) => q.body.recipient), W.slice(0, n).map((w) => keys[w].address), `${n}`);
    assert.deepEqual(s.sends.map((x) => x.tx.to), W.slice(0, n).map((w) => DEP[w]), `${n}`);
    assert.equal(Object.values(s.job.data.relayResults).filter((r) => r.status === 'success').length, n);
    for (const a of at) assert.ok(at.filter((b) => b >= a && b < a + 60000).length <= 4, `${n}: more than 4 quotes in the minute from ${a}`);
    assert.equal(at[at.length - 1], lastAt);
  }
});

// --- Top up: each destination is sent only what it is missing ---

const W3 = keys.w3.address;

test('exact sends the amount asked for whatever the destination holds, and reads no balance', async () => {
  const s = setup({
    targets: [t('w1', '0.05')],
    balances: { [W1]: E('1') },
    quotes: { [W1]: [ok('w1', '0.05')] },
    statuses: { [R.w1]: [success('w1')] },
  });
  await s.run();
  assert.deepEqual(s.calls.quotes.map((q) => q.body.amount), [E('0.05').toString()]);
  assert.equal(s.reads.length, 0);
});

test('top up: each destination is quoted and paid only what it is missing; one already holding the amount is neither quoted nor paid, and costs no wait', async () => {
  const s = setup({
    mode: 'topup',
    targets: [t('w1', '0.05'), t('w2', '0.1'), t('w3', '0.05')],
    balances: { [W1]: E('0.02'), [W2]: E('0.1') }, // w3 holds nothing
    quotes: { [W1]: [ok('w1', '0.03')], [W3]: [ok('w3', '0.05')] },
    statuses: { [R.w1]: [success('w1')], [R.w3]: [success('w3')] },
  });
  await s.run();
  assert.deepEqual(s.calls.quotes.map((q) => [q.body.recipient, q.body.amount]), [[W1, E('0.03').toString()], [W3, E('0.05').toString()]]);
  assert.deepEqual(s.sends.map((x) => [x.tx.to, x.tx.value]), [[DEP.w1, E('0.03') + FEE], [DEP.w3, E('0.05') + FEE]]);
  assert.deepEqual(s.sleeps, [4000]); // one gap, between w1 and w3; the skipped w2 waited for nothing
  const r = s.job.data.relayResults;
  assert.deepEqual([r.w1.amountWei, r.w1.status], [E('0.03').toString(), 'success']);
  assert.deepEqual([r.w2.status, r.w2.heldWei, r.w2.amountWei], ['skipped', E('0.1').toString(), '0']);
  assert.equal(s.job.steps['hype:w2'], undefined);
  assert.ok(s.job.log.some((m) => m.includes(W2) && /already holds/.test(m)), s.job.log.join('\n'));
});

test('top up: on Resume a deposit already made is never re-planned from the balance, even once the fill shows in it', async () => {
  const s = setup({
    mode: 'topup',
    targets: [t('w1', '0.05')],
    balances: { [W1]: E('0.05') },
    steps: { 'hype:w1': { status: 'mined', hash: '0xdep', nonce: 0, raw: '0xraw', kind: 'transfer', from: SRC } },
    relayResults: { w1: record('w1', { amountWei: E('0.03').toString(), status: 'deposited', quotedAt: -120000 }) },
    statuses: { [R.w1]: [success('w1')] },
  });
  await s.run();
  assert.equal(s.calls.quotes.length, 0);
  assert.equal(s.sends.length, 0);
  assert.equal(s.reads.length, 0);
  assert.deepEqual([s.job.data.relayResults.w1.status, s.job.data.relayResults.w1.amountWei], ['success', E('0.03').toString()]);
});

test('top up: a balance that cannot be read stops the job before that wallet is quoted or paid', async () => {
  const s = setup({
    mode: 'topup',
    targets: [t('w1', '0.05')],
    readFails: new Error('read node down'),
    quotes: { [W1]: [ok('w1', '0.05')] },
  });
  await assert.rejects(s.run(), /read node down/);
  assert.equal(s.calls.quotes.length, 0);
  assert.equal(s.sends.length, 0);
});

// --- The double-pay guard: no new send to a wallet Relay may still be paying ---

const MINED = { status: 'mined', hash: '0xdep', nonce: 0, raw: '0xraw', kind: 'transfer', from: SRC };
const relayJob = (id, w, rec, step) => ({ id, type: 'fund', status: 'failed', data: { relay: true, targets: [t(w, '0.05')], relayResults: { [w]: record(w, rec) } }, steps: step ? { [`hype:${w}`]: step } : {} });

function guard(jobs, statuses = {}) {
  const { fetchImpl, calls } = relay({ quotes: {}, statuses, now: () => 0 });
  const ctx = { config: { relayApiUrl: BASE }, fetchImpl, jobs: { list: (user, opts) => { assert.equal(user, 'u'); assert.equal(opts.limit, Infinity); return jobs; } } };
  return { calls, check: (addresses, opts) => assertNoUnfinishedRelay(ctx, 'u', addresses, opts) };
}

test('guard: a new send to a wallet whose earlier Relay deposit landed but is not reported paid is a 409 naming the wallet, the job and the request', async () => {
  const g = guard([relayJob('old', 'w1', { status: 'deposited' }, MINED)], { [R.w1]: [status('waiting')] });
  await assert.rejects(g.check([W2, W1]), (err) => {
    assert.equal(err.status, 409);
    for (const part of [W1, 'old', R.w1, 'waiting']) assert.ok(err.message.includes(part), `${part} missing from: ${err.message}`);
    assert.match(err.message, /Resume/);
    assert.match(err.message, /twice/);
    return true;
  });
  assert.deepEqual(g.calls.statuses, [R.w1]);
});

test('guard: which earlier records block a new send to the same wallet, and which do not', async () => {
  const refused = [
    ['deposit mined, Relay still waiting', { status: 'deposited' }, MINED, [status('waiting')]],
    ['deposit mined, Relay reports a failure it may still refund', { status: 'deposited' }, MINED, [status('failure')]],
    ['deposit mined before its record said so', { status: 'quoted' }, MINED, [status('pending')]],
    ['deposit sent, not yet mined', { status: 'deposited' }, { ...MINED, status: 'sent' }, [status('waiting')]],
    ['deposit mined, Relay unreadable', { status: 'deposited' }, MINED, [{ http: { status: 500, json: {} } }]],
    ['deposit mined, a success with no fill hash yet', { status: 'deposited' }, MINED, [status('success')]],
  ];
  for (const [why, rec, step, answers] of refused) {
    const g = guard([relayJob('old', 'w1', rec, step)], { [R.w1]: answers });
    await assert.rejects(g.check([W1]), (err) => err.status === 409, why);
  }

  const allowed = [
    ['Relay paid it, not yet recorded', { status: 'deposited' }, MINED, [success('w1')]],
    ['Relay refunded it, not yet recorded', { status: 'deposited' }, MINED, [status('refund')]],
    ['Relay failed and could not refund', { status: 'deposited' }, MINED, [status('failure', { refundFailReason: 'REFUND_FAILED' })]],
    ['recorded paid', { status: 'success' }, MINED, null],
    ['recorded refunded', { status: 'refund' }, MINED, null],
    ['recorded failed', { status: 'failure' }, MINED, null],
    ['top up skipped it', { status: 'skipped' }, null, null],
    ['dry run', { status: 'dry-run' }, { status: 'signed', hash: '0xdep', nonce: 0, dryRun: true, kind: 'transfer', from: SRC }, null],
    ['quoted, never signed', { status: 'quoted' }, null, null],
    ['deposit refused by the RPC', { status: 'quoted' }, { status: 'refused', kind: 'transfer', from: SRC }, null],
    ['deposit dropped', { status: 'deposited' }, { ...MINED, status: 'dropped' }, null],
    ['deposit reverted', { status: 'deposited' }, { ...MINED, status: 'reverted' }, null],
  ];
  for (const [why, rec, step, answers] of allowed) {
    const g = guard([relayJob('old', 'w1', rec, step)], answers ? { [R.w1]: answers } : {});
    await g.check([W1]);
    if (!answers) assert.deepEqual(g.calls.statuses, [], `${why}: Relay was asked for nothing`);
  }
});

test('guard: a wallet the earlier job never paid, a job that is not a Relay send, and the job being resumed itself do not block', async () => {
  const launch = { id: 'launch', type: 'fund', status: 'failed', data: { targets: [t('w1', '0.05')] }, steps: { 'hype:w1': MINED } };
  const sweep = { id: 'sweep', type: 'sweep', status: 'failed', data: { walletIds: ['w1'] }, steps: { 'hype:w1': MINED } };
  const old = relayJob('old', 'w1', { status: 'deposited' }, MINED);
  const g = guard([launch, sweep, old], { [R.w1]: [status('waiting')] });
  await g.check([W2]);
  await g.check([W1.toLowerCase(), W2], { exceptJobId: 'old' });
  assert.deepEqual(g.calls.statuses, []);
  await assert.rejects(g.check([W1.toLowerCase()]), (err) => err.status === 409);
});
