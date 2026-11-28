'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, MaxUint256, getAddress } = require('ethers');
const { runFund } = require('./fund');
const { ERC20 } = require('../montra/abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const ROUTER = '0x00000000000000000000000000000000000000d1';
const QUOTE = '0x00000000000000000000000000000000000000c2';
const HYPE0 = '0x0000000000000000000000000000000000000000';
const keys = { dev: new Wallet(`0x${'11'.repeat(32)}`), w1: new Wallet(`0x${'22'.repeat(32)}`), w2: new Wallet(`0x${'33'.repeat(32)}`) };
const DEV = keys.dev.address;
const W1 = keys.w1.address;
const W2 = keys.w2.address;
const E = (n) => BigInt(Math.round(Number(n) * 1e6)) * 10n ** 12n;

const t = (walletId, hype, quote = '0') => ({ walletId, address: keys[walletId].address, hypeWei: E(hype).toString(), quoteWei: (BigInt(quote) * 10n ** 6n).toString() });

// opts: { mode, targets, quote, approveQuote, hypeBal: {addr: wei}, quoteBal, allowance, steps, stopAfter }
function fundSetup(opts) {
  const { mode = 'exact', targets, quote = HYPE0, approveQuote = true, hypeBal = {}, quoteBal = {}, allowance = {}, steps = {}, stopAfter } = opts;
  const sends = [];
  const job = { id: 'j', data: { quote, mode, approveQuote, targets }, steps };
  const handle = {
    get: () => job,
    update: (m) => m(job),
    shouldStop: () => (stopAfter !== undefined ? sends.length >= stopAfter : false),
    log() {},
  };
  const ctx = {
    montra: { addresses: async () => ({ router: ROUTER }) },
    read: fakeRpc({
      eth_getBalance: ([a]) => `0x${(hypeBal[getAddress(a)] || 0n).toString(16)}`,
      eth_estimateGas: () => '0x186a0', // 100000
      eth_call: ethCallHandler({ [QUOTE]: { iface: ERC20, fns: {
        balanceOf: ([a]) => [quoteBal[getAddress(a)] || 0n],
        allowance: ([a]) => [allowance[getAddress(a)] || 0n],
      } } }),
    }),
    sender: {
      send: async (o) => {
        sends.push({ from: o.wallet.address, tx: o.tx, kind: o.kind });
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xraw', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async (o) => { sends.push({ from: o.address, resent: true, kind: o.kind }); return { hash: o.hash }; },
    },
  };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV }), signer: (id) => keys[id] };
  return { ctx, sends, handle, keystore, job };
}

test('exact mode sends each target its HYPE from the dev wallet', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ mode: 'exact', targets: [t('w1', '0.05'), t('w2', '0.10')] });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => [s.from, s.tx.to, s.tx.value, s.tx.gasLimit, s.kind]), [
    [DEV, W1, 5n * 10n ** 16n, 21000n, 'transfer'],
    [DEV, W2, 10n ** 17n, 21000n, 'transfer'],
  ]);
});

test('topup mode sends only the shortfall, and nothing to a wallet already at target', async () => {
  const { ctx, sends, handle, keystore, job } = fundSetup({
    mode: 'topup', targets: [t('w1', '0.05'), t('w2', '0.05')],
    hypeBal: { [W1]: E('0.03'), [W2]: E('0.05') },
  });
  await runFund(ctx, handle, { keystore });
  assert.equal(sends.length, 1);
  assert.equal(sends[0].tx.to, W1);
  assert.equal(sends[0].tx.value, E('0.02'));
  assert.equal(job.steps['hype:w2'], undefined);
});

test('ERC-20 quote: transfer from dev, then approve(router, max) signed by the wallet', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ quote: QUOTE, targets: [t('w1', '0.05', '100')] });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => [s.from, s.kind]), [[DEV, 'transfer'], [DEV, 'transfer'], [W1, 'approval']]);
  const xfer = ERC20.parseTransaction({ data: sends[1].tx.data });
  assert.equal(sends[1].tx.to, QUOTE);
  assert.equal(xfer.name, 'transfer');
  assert.equal(xfer.args[0], W1);
  assert.equal(xfer.args[1], 100n * 10n ** 6n);
  assert.equal(sends[1].tx.gasLimit, 125000n); // estimateGas 100000 x 1.25
  const appr = ERC20.parseTransaction({ data: sends[2].tx.data });
  assert.equal(appr.name, 'approve');
  assert.equal(appr.args[0], getAddress(ROUTER));
  assert.equal(appr.args[1], MaxUint256);
  assert.equal(sends[2].tx.gasLimit, 100000n);
});

test('the approval is skipped when the allowance is already at least MaxUint256 / 2', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ quote: QUOTE, targets: [t('w1', '0.05', '100')], allowance: { [W1]: MaxUint256 / 2n } });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.kind), ['transfer', 'transfer']);
});

test('approveQuote false sends no approval', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ quote: QUOTE, approveQuote: false, targets: [t('w1', '0.05', '100')] });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.kind), ['transfer', 'transfer']);
});

test('resume: a mined hype step sends nothing again for that wallet', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({
    targets: [t('w1', '0.05'), t('w2', '0.05')],
    steps: { 'hype:w1': { status: 'mined', hash: '0xold', nonce: 0 } },
  });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.tx.to), [W2]);
});

test('resume in topup mode: a pending step is resent even though the balance now covers it', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({
    mode: 'topup', targets: [t('w1', '0.05')], hypeBal: { [W1]: E('0.05') },
    steps: { 'hype:w1': { status: 'sent', raw: '0xraw0', hash: '0xold', nonce: 4, kind: 'transfer', from: DEV } },
  });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends, [{ from: DEV, resent: true, kind: 'transfer' }]);
});

test('resume in topup mode: a mined step is not paid again after the balance was spent', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({
    mode: 'topup', targets: [t('w1', '0.05')], hypeBal: { [W1]: 0n },
    steps: { 'hype:w1': { status: 'mined', hash: '0xold', nonce: 4 } },
  });
  await runFund(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
});

test('stop: no later target is sent once shouldStop turns true', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ targets: [t('w1', '0.05'), t('w2', '0.05')], stopAfter: 1 });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.tx.to), [W1]);
});

test('HYPE quote: no quote transfer and no approval steps at all', async () => {
  const { ctx, handle, keystore, job } = fundSetup({ targets: [t('w1', '0.05', '100')] });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(Object.keys(job.steps), ['hype:w1']);
});

test('resume: a dropped step signs nothing for that key, and says so in the log', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({
    targets: [t('w1', '0.05')],
    steps: { 'hype:w1': { status: 'dropped', raw: '0xraw0', hash: '0xold', nonce: 4 } },
  });
  const logs = [];
  handle.log = (m) => logs.push(m);
  await runFund(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
  assert.match(logs[0], /^hype:w1 was dropped; a later job may have replaced it\. Start a new fund \(top up\)/);
});

test('resume in topup mode: a dropped step is not re-planned from the balance either', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({
    mode: 'topup', targets: [t('w1', '0.05')], hypeBal: { [W1]: 0n },
    steps: { 'hype:w1': { status: 'dropped', raw: '0xraw0', hash: '0xold', nonce: 4 } },
  });
  await runFund(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
});

// ---- scopes: the transfer scope signs from its SOURCE wallet and never approves ----
const { SCOPES } = require('../wallets/scopes');
keys.src = new Wallet(`0x${'44'.repeat(32)}`);
const SRC = keys.src.address;
const scopedKeystore = (keystore) => ({
  ...keystore,
  walletWithRole: (role) => (role === 'source' ? { id: 'src', address: SRC } : role === 'dev' ? { id: 'dev', address: DEV } : null),
});

test('transfer scope: every transfer is signed by the source wallet, not the dev wallet', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ quote: QUOTE, approveQuote: false, targets: [t('w1', '0.05', '100'), t('w2', '0.10')] });
  await runFund(ctx, handle, { keystore: scopedKeystore(keystore), scope: SCOPES.transfer });
  assert.deepEqual(sends.map((s) => [s.from, s.tx.to]), [[SRC, W1], [SRC, QUOTE], [SRC, W2]]);
  assert.ok(sends.every((s) => s.from === SRC));
});

test('transfer scope: even a job record with approveQuote true (hand-edited) sends no approval', async () => {
  const { ctx, sends, handle, keystore, job } = fundSetup({ quote: QUOTE, approveQuote: true, targets: [t('w1', '0.05', '100')] });
  await runFund(ctx, handle, { keystore: scopedKeystore(keystore), scope: SCOPES.transfer });
  assert.deepEqual(sends.map((s) => [s.from, s.kind]), [[SRC, 'transfer'], [SRC, 'transfer']]);
  assert.equal(Object.keys(job.steps).some((k) => k.startsWith('approveQuote')), false);
});

test('launch scope passed explicitly behaves as the default: signs from dev and approves', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ quote: QUOTE, targets: [t('w1', '0.05', '100')] });
  await runFund(ctx, handle, { keystore: scopedKeystore(keystore), scope: SCOPES.launch });
  assert.deepEqual(sends.map((s) => [s.from, s.kind]), [[DEV, 'transfer'], [DEV, 'transfer'], [W1, 'approval']]);
});

test('transfer scope with no source wallet throws a 404 and signs nothing', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ targets: [t('w1', '0.05')] });
  await assert.rejects(runFund(ctx, handle, { keystore: { ...keystore, walletWithRole: () => null }, scope: SCOPES.transfer }), (e) => e.status === 404 && /no source wallet/.test(e.message));
  assert.equal(sends.length, 0);
});
