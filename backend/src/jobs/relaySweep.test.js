'use strict';
// The sweep through Relay: each wallet pays its HYPE to a Relay deposit address and a Relay solver
// pays the source. These tests pin what keeps that from losing money: the amount leaves room for
// gas, the request is on record before anything is signed, Resume never re-quotes a deposit that
// may land, a wallet is done only once Relay reports the fill, and dust is left where it is.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, getAddress } = require('ethers');
const { runRelaySweep } = require('./relaySweep');
const { ERC20 } = require('../montra/abi');
const { fakeFetch } = require('../../test/helpers/fakeFetch');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const BASE = 'https://relay.test';
const ZERO = '0x0000000000000000000000000000000000000000';
const TOK = '0x00000000000000000000000000000000000000a1';
const keys = { dev: new Wallet(`0x${'11'.repeat(32)}`), w1: new Wallet(`0x${'22'.repeat(32)}`), w2: new Wallet(`0x${'33'.repeat(32)}`), w3: new Wallet(`0x${'44'.repeat(32)}`) };
const DEV = keys.dev.address;
const W1 = keys.w1.address;
const W2 = keys.w2.address;
const W3 = keys.w3.address;
const DEP = { w1: getAddress('0x0042f0d087c59427c74321f2cfdce1690696509d'), w2: getAddress('0x9f8e7d6c5b4a39281706f5e4d3c2b1a098765432'), w3: getAddress('0x1f8e7d6c5b4a39281706f5e4d3c2b1a098765432') };
const R = { w1: `0x${'a1'.repeat(32)}`, w2: `0x${'b2'.repeat(32)}`, w3: `0x${'c3'.repeat(32)}` };
const FILL = { w1: `0x${'f1'.repeat(32)}`, w2: `0x${'f2'.repeat(32)}`, w3: `0x${'f3'.repeat(32)}` };
const E = (n) => BigInt(Math.round(Number(n) * 1e6)) * 10n ** 12n;
const FEE = 464718758619680n;
// base fee 5 -> maxFeePerGas 10; the reserve is twice a transfer's gas at that cap.
const MAX_FEE = 10n;
const RESERVE = 21000n * MAX_FEE * 2n;
const idOf = (address) => Object.keys(keys).find((k) => keys[k].address === getAddress(address));

// A POST /quote/v2 answer to an EXACT_INPUT quote: the wallet pays `amount`, the source gets it less the fee.
function quoteFor(body, { fee = FEE, value, to, from, recipient = DEV } = {}) {
  const id = idOf(body.user);
  const amount = BigInt(body.amount);
  const tx = { from: from || body.user, to: to || DEP[id], data: '0x', value: (value ?? amount).toString(), chainId: 99901, gas: '90000' };
  return {
    requestId: R[id],
    steps: [{ id: 'deposit', kind: 'transaction', requestId: R[id], depositAddress: DEP[id], items: [{ status: 'incomplete', data: tx }] }],
    details: { operation: 'send', sender: body.user, recipient, currencyIn: { amount: amount.toString() }, currencyOut: { amount: (amount - fee).toString() } },
  };
}

const status = (value, extra = {}) => ({ status: value, inTxHashes: [], txHashes: [], failReason: 'N/A', refundFailReason: 'N/A', ...extra });
const success = (w) => status('success', { txHashes: [FILL[w]] });

// opts: walletIds, tokens, hypeBal {addr: wei}, tokBal {addr: n}, quotes {walletId: opts|{http}} (default: a good
// quote), statuses {requestId: [answer, ...]} (the last repeats; default success), steps, relayResults, dryRun,
// config, stopWhen, sendFails.
function setup({ walletIds = ['w1'], tokens = [], hypeBal = {}, tokBal = {}, quotes = {}, statuses = {}, steps = {}, relayResults, dryRun = false, config = {}, stopWhen = () => false, sendFails }) {
  let clock = 0;
  const sends = [];
  const sleeps = [];
  const calls = { quotes: [], statuses: [] };
  const job = { id: 'j', data: { scope: 'launch', relay: true, sourceAddress: DEV, walletIds, tokens, dryRun }, steps, log: [] };
  if (relayResults) job.data.relayResults = relayResults;
  const handle = { get: () => job, update: (m) => m(job), shouldStop: () => stopWhen({ sends, sleeps, calls }), log: (message) => job.log.push(message) };
  const fetchImpl = fakeFetch([
    (url, init) => {
      if (!url.startsWith(`${BASE}/quote/`)) return undefined;
      const body = JSON.parse(init.body);
      calls.quotes.push({ url, body, at: clock });
      const q = quotes[idOf(body.user)] || {};
      return q.http || { json: quoteFor(body, q) };
    },
    (url) => {
      const m = url.match(/^https:\/\/relay\.test\/intents\/status\/v3\?requestId=(0x[0-9a-f]+)$/i);
      if (!m) return undefined;
      calls.statuses.push(m[1]);
      const queue = statuses[m[1]] || [success(Object.keys(R).find((k) => R[k] === m[1]))];
      return { json: queue.length > 1 ? queue.shift() : queue[0] };
    },
  ]);
  const read = fakeRpc({
    eth_getBalance: ([a]) => `0x${(hypeBal[getAddress(a)] || 0n).toString(16)}`,
    eth_estimateGas: () => '0x186a0',
    eth_getBlockByNumber: () => ({ baseFeePerGas: '0x5' }),
    eth_call: ethCallHandler({ [TOK]: { iface: ERC20, fns: { balanceOf: ([a]) => [tokBal[getAddress(a)] || 0n] } } }),
  });
  const ctx = {
    config: {
      chainId: 99901, dryRun, relayApiUrl: BASE,
      relayQuoteGapMs: 4000, relayQuoteRetries: 2, relayQuoteBackoffMs: 1000,
      relayMaxFeeBps: 100, relayMaxFeeWei: E('0.002'), relaySweepMinWei: E('0.002'),
      relayStatusPollMs: 3000, relayStatusTimeoutMs: 9000, relayWalletsPerMin: 4,
      ...config,
    },
    fetchImpl,
    read,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    sender: {
      send: async (o) => {
        const tx = typeof o.tx === 'function' ? o.tx({ maxFeePerGas: o.feeAtSign || MAX_FEE }) : o.tx;
        sends.push({ from: o.wallet.address, tx, kind: o.kind, recordAtSend: structuredClone(job.data.relayResults || {}) });
        if (sendFails) throw sendFails;
        const hash = `0x${sends.length}`;
        if (dryRun) {
          await o.persist({ status: 'signed', hash, nonce: sends.length, dryRun: true });
          return { dryRun: true, hash, nonce: sends.length };
        }
        await o.persist({ status: 'mined', hash, nonce: sends.length, raw: '0xraw', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash };
      },
      resend: async (o) => {
        sends.push({ from: o.address, resent: true, raw: o.raw, kind: o.kind });
        await o.persist({ status: 'mined', hash: o.hash, nonce: o.nonce, raw: o.raw, receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: o.hash };
      },
    },
  };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV }), signer: (id) => keys[id] };
  return { ctx, job, sends, sleeps, calls, read, run: () => runRelaySweep(ctx, handle, { keystore }) };
}

test('each wallet pays its balance less a gas reserve to its own Relay deposit address, and the source is the recipient', async () => {
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('1'), [W2]: E('0.5') } });
  await s.run();
  assert.deepEqual(s.sends.map((x) => [x.from, x.tx.to, x.tx.value, x.tx.data, x.tx.gasLimit, x.kind]), [
    [W1, DEP.w1, E('1') - RESERVE, '0x', 21000n, 'transfer'],
    [W2, DEP.w2, E('0.5') - RESERVE, '0x', 21000n, 'transfer'],
  ]);
  assert.deepEqual(s.calls.quotes[0].body, {
    user: W1, recipient: DEV, originChainId: 99901, destinationChainId: 99901, originCurrency: ZERO, destinationCurrency: ZERO,
    amount: (E('1') - RESERVE).toString(), tradeType: 'EXACT_INPUT', useDepositAddress: true, strict: true, refundTo: W1,
  });
  const r = s.job.data.relayResults;
  assert.deepEqual([r.w1.status, r.w1.requestId, r.w1.depositAddress, r.w1.amountWei, r.w1.outWei, r.w1.fillTxHashes],
    ['success', R.w1, DEP.w1, (E('1') - RESERVE).toString(), (E('1') - RESERVE - FEE).toString(), [FILL.w1]]);
  assert.equal(r.w2.status, 'success');
  assert.deepEqual(Object.keys(s.job.steps), ['hype:w1', 'hype:w2']);
});

test('the Relay request is on record before the deposit is signed', async () => {
  const s = setup({ hypeBal: { [W1]: E('1') } });
  await s.run();
  const at = s.sends[0].recordAtSend.w1;
  assert.deepEqual([at.status, at.requestId, at.depositAddress], ['quoted', R.w1, DEP.w1]);
});

test('a wallet with too little to send is dust: no quote, no send, and the job does not fail', async () => {
  const s = setup({ walletIds: ['w1', 'w2', 'w3'], hypeBal: { [W1]: E('0.002') + RESERVE - 1n, [W2]: E('0.002') + RESERVE } });
  await s.run();
  assert.deepEqual(s.calls.quotes.map((q) => q.body.user), [W2]);
  assert.deepEqual(s.sends.map((x) => x.from), [W2]);
  const r = s.job.data.relayResults;
  assert.deepEqual([r.w1.status, r.w1.balanceWei, r.w3.status, r.w3.balanceWei, r.w2.status], ['dust', (E('0.002') + RESERVE - 1n).toString(), 'dust', '0', 'success']);
  assert.match(s.job.log.join('\n'), new RegExp(`${W1} holds .* too little to send through Relay`));
  assert.doesNotMatch(s.job.log.join('\n'), new RegExp(W3)); // an empty wallet is not worth a line
});

test('a fee above the limit makes the wallet dust: nothing is signed, and the next wallet is swept', async () => {
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('0.01'), [W2]: E('1') }, quotes: { w1: { fee: E('0.002') + 1n } } });
  await s.run();
  assert.deepEqual(s.sends.map((x) => x.from), [W2]);
  const r = s.job.data.relayResults;
  assert.deepEqual([r.w1.status, r.w1.feeWei, r.w1.requestId], ['dust', (E('0.002') + 1n).toString(), undefined]);
  assert.match(s.job.log.join('\n'), /Relay's fee for .* above the .* allowed/);
});

test('a deposit Relay asks for that differs from the plan fails the job before anything is signed', async () => {
  for (const [bad, pattern] of [[{ to: W3 }, /not to its deposit address/], [{ recipient: W3 }, /quoted for recipient/], [{ value: 1n }, /not the .* the wallet has to send/], [{ from: W3 }, /another sender/]]) {
    const s = setup({ hypeBal: { [W1]: E('1') }, quotes: { w1: bad } });
    await assert.rejects(s.run(), pattern);
    assert.equal(s.sends.length, 0);
    assert.equal(s.job.data.relayResults, undefined);
  }
});

test('tokens go first and directly to the source, then the HYPE through Relay', async () => {
  const s = setup({ tokens: [TOK], hypeBal: { [W1]: E('1') }, tokBal: { [W1]: 7n } });
  await s.run();
  assert.deepEqual(s.sends.map((x) => [x.from, x.tx.to]), [[W1, TOK], [W1, DEP.w1]]);
  const x = ERC20.parseTransaction({ data: s.sends[0].tx.data });
  assert.deepEqual([x.name, x.args[0], x.args[1]], ['transfer', DEV, 7n]);
  assert.deepEqual(Object.keys(s.job.steps), [`token:${TOK}:w1`, 'hype:w1']);
});

test('a refund goes back to the wallet: the job carries on, then fails naming the wallet to sweep again', async () => {
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('1'), [W2]: E('1') }, statuses: { [R.w1]: [status('refund')] } });
  await assert.rejects(s.run(), new RegExp(`Relay refunded the deposit of ${W1} back to that wallet; it was not swept`));
  assert.deepEqual(s.sends.map((x) => x.from), [W1, W2]);
  assert.deepEqual([s.job.data.relayResults.w1.status, s.job.data.relayResults.w2.status], ['refund', 'success']);
});

test('a failure Relay could not refund stops the job at once', async () => {
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('1'), [W2]: E('1') }, statuses: { [R.w1]: [status('failure', { failReason: 'x', refundFailReason: 'no route' })] } });
  await assert.rejects(s.run(), /could not refund the deposit \(no route\)\. Contact Relay with request 0xa1/);
  assert.deepEqual(s.sends.map((x) => x.from), [W1]);
  assert.equal(s.job.data.relayResults.w1.status, 'failure');
});

test('a wait that runs out fails the job; Resume checks the same request again and never asks for a new quote', async () => {
  const statuses = { [R.w1]: [status('pending')] };
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('1'), [W2]: E('1') }, statuses });
  await assert.rejects(s.run(), /Relay has not finished paying the source .* Resume to check again/);
  assert.deepEqual([s.sends.length, s.calls.quotes.length, s.job.data.relayResults.w1.status], [1, 1, 'deposited']);
  statuses[R.w1] = [success('w1')];
  await s.run();
  assert.deepEqual(s.calls.quotes.map((q) => q.body.user), [W1, W2]);
  assert.deepEqual(s.sends.map((x) => x.from), [W1, W2]);
  assert.deepEqual([s.job.data.relayResults.w1.status, s.job.data.relayResults.w2.status], ['success', 'success']);
});

test('Resume resends a deposit left signed with its own bytes, then waits for its recorded request', async () => {
  const s = setup({
    hypeBal: { [W1]: 5n }, // the deposit landed: the balance would not plan it again
    steps: { 'hype:w1': { status: 'sent', raw: '0xsigned', hash: '0xh', nonce: 3, kind: 'transfer', from: W1 } },
    relayResults: { w1: { walletId: 'w1', address: W1, amountWei: '1', requestId: R.w1, depositAddress: DEP.w1, status: 'quoted' } },
  });
  await s.run();
  assert.deepEqual(s.sends, [{ from: W1, resent: true, raw: '0xsigned', kind: 'transfer' }]);
  assert.equal(s.calls.quotes.length, 0);
  assert.deepEqual([s.job.data.relayResults.w1.status, s.job.data.relayResults.w1.hash], ['success', '0xh']);
});

test('Resume leaves alone a wallet already paid, refunded or left as dust', async () => {
  const mined = (w) => ({ status: 'mined', hash: `0x${w}`, nonce: 1, raw: '0xraw', kind: 'transfer', from: keys[w].address });
  const s = setup({
    walletIds: ['w1', 'w2', 'w3'],
    hypeBal: { [W1]: E('1'), [W2]: E('1'), [W3]: E('1') },
    steps: { 'hype:w1': mined('w1'), 'hype:w2': mined('w2') },
    relayResults: { w1: { requestId: R.w1, status: 'success' }, w2: { requestId: R.w2, status: 'refund' }, w3: { status: 'dust' } },
  });
  await assert.rejects(s.run(), new RegExp(`Relay refunded the deposit of ${W2}`));
  assert.deepEqual([s.sends.length, s.calls.quotes.length, s.calls.statuses.length], [0, 0, 0]);
});

test('a quote whose deposit was refused before it left is planned again from the balance', async () => {
  const s = setup({
    hypeBal: { [W1]: E('1') },
    steps: { 'hype:w1': { status: 'refused', hash: '0xold', nonce: 1, kind: 'transfer', from: W1 } },
    relayResults: { w1: { walletId: 'w1', address: W1, requestId: `0x${'ee'.repeat(32)}`, status: 'quoted' } },
  });
  await s.run();
  assert.equal(s.calls.quotes.length, 1);
  assert.deepEqual([s.job.data.relayResults.w1.requestId, s.job.data.relayResults.w1.status], [R.w1, 'success']);
});

test('if the fee rose past the reserve by signing time, the deposit is refused rather than signed short', async () => {
  const s = setup({ hypeBal: { [W1]: E('1') } });
  const send = s.ctx.sender.send;
  s.ctx.sender.send = (o) => send({ ...o, feeAtSign: MAX_FEE * 2n + 1n });
  await assert.rejects(s.run(), /balance no longer covers the deposit and its gas/);
  assert.equal(s.sends.length, 0);
  // At exactly twice the fee the reserve still covers it.
  const t = setup({ hypeBal: { [W1]: E('1') } });
  const send2 = t.ctx.sender.send;
  t.ctx.sender.send = (o) => send2({ ...o, feeAtSign: MAX_FEE * 2n });
  await t.run();
  assert.equal(t.sends.length, 1);
});

test('a stop is honoured between wallets and while waiting for Relay', async () => {
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('1'), [W2]: E('1') }, stopWhen: ({ sends }) => sends.length >= 1, statuses: { [R.w1]: [status('pending')] } });
  await s.run(); // no throw: stopped
  assert.deepEqual([s.sends.length, s.calls.quotes.length, s.job.data.relayResults.w1.status], [1, 1, 'deposited']);
});

test('a dry run asks for the quote, signs, sends nothing and waits for no fill', async () => {
  const s = setup({ walletIds: ['w1', 'w2'], hypeBal: { [W1]: E('1'), [W2]: E('1') }, dryRun: true });
  await s.run();
  assert.deepEqual([s.calls.quotes.length, s.calls.statuses.length], [2, 0]);
  assert.deepEqual([s.job.data.relayResults.w1.status, s.job.data.relayResults.w2.status], ['dry-run', 'dry-run']);
});

test('quotes are paced evenly: none before the first, then one every 15 s (4 a minute)', async () => {
  const s = setup({ walletIds: ['w1', 'w2', 'w3'], hypeBal: { [W1]: E('1'), [W2]: E('1'), [W3]: E('1') } });
  await s.run();
  assert.deepEqual(s.sleeps, [15000, 15000]);
  assert.deepEqual(s.calls.quotes.map((q) => q.at), [0, 15000, 30000]);
});

test('a Relay quote refusal that can be retried is retried with a backoff; one that cannot fails the job', async () => {
  const s = setup({ hypeBal: { [W1]: E('1') }, quotes: { w1: { http: { status: 400, json: { message: 'amount too low' } } } } });
  await assert.rejects(s.run(), /Relay quote failed \(400\): amount too low/);
  assert.equal(s.calls.quotes.length, 1);
  const t = setup({ hypeBal: { [W1]: E('1') }, quotes: { w1: { http: { status: 429, json: { message: 'slow down' } } } } });
  await assert.rejects(t.run(), /Relay quote failed \(429\)/);
  assert.deepEqual([t.calls.quotes.length, t.sleeps], [3, [1000, 2000]]);
});
