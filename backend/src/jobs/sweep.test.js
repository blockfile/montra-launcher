'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, getAddress } = require('ethers');
const { runSweep } = require('./sweep');
const { ERC20 } = require('../montra/abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const TOK_A = '0x00000000000000000000000000000000000000a1';
const TOK_B = '0x00000000000000000000000000000000000000b2';
const keys = { dev: new Wallet(`0x${'11'.repeat(32)}`), w1: new Wallet(`0x${'22'.repeat(32)}`), w2: new Wallet(`0x${'33'.repeat(32)}`) };
const DEV = keys.dev.address;
const W1 = keys.w1.address;
const W2 = keys.w2.address;

// opts: { walletIds, tokens, hypeBal: {addr: wei}, tokBal: {tok: {addr: n}}, baseFee, steps, stopAfter }
function setup(opts) {
  const { walletIds = ['w1'], tokens = [TOK_A, TOK_B], hypeBal = {}, tokBal = {}, baseFee = '0x5', steps = {}, stopAfter } = opts;
  const sends = [];
  const job = { id: 'j', data: { walletIds, tokens }, steps };
  const handle = {
    get: () => job,
    update: (m) => m(job),
    shouldStop: () => (stopAfter !== undefined ? sends.length >= stopAfter : false),
    log() {},
  };
  const bal = (tok) => ([a]) => [(tokBal[tok] && tokBal[tok][getAddress(a)]) || 0n];
  const read = fakeRpc({
    eth_getBalance: ([a]) => `0x${(hypeBal[getAddress(a)] || 0n).toString(16)}`,
    eth_estimateGas: () => '0x186a0', // 100000
    eth_getBlockByNumber: () => ({ baseFeePerGas: baseFee }), // base 5 -> maxFeePerGas 10
    eth_call: ethCallHandler({
      [TOK_A]: { iface: ERC20, fns: { balanceOf: bal(TOK_A) } },
      [TOK_B]: { iface: ERC20, fns: { balanceOf: bal(TOK_B) } },
    }),
  });
  const ctx = {
    read,
    sender: {
      send: async (o) => {
        const tx = typeof o.tx === 'function' ? o.tx({ maxFeePerGas: 10n }) : o.tx;
        read.calls.push({ method: 'SEND' });
        sends.push({ from: o.wallet.address, tx, kind: o.kind });
        await o.persist({ status: 'mined', hash: `0x${sends.length}`, nonce: sends.length, raw: '0xraw', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } });
        return { hash: `0x${sends.length}` };
      },
      resend: async (o) => { sends.push({ from: o.address, resent: true, kind: o.kind }); return { hash: o.hash }; },
    },
  };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV }), signer: (id) => keys[id] };
  return { ctx, sends, handle, keystore, job, read };
}

test('per wallet: every token transfer to the dev wallet, in order, then the HYPE sweep', async () => {
  const { ctx, sends, handle, keystore } = setup({
    walletIds: ['w1', 'w2'], hypeBal: { [W1]: 10n ** 18n, [W2]: 10n ** 18n },
    tokBal: { [TOK_A]: { [W1]: 5n, [W2]: 6n }, [TOK_B]: { [W1]: 7n } },
  });
  await runSweep(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => [s.from, s.tx.to]), [
    [W1, TOK_A], [W1, TOK_B], [W1, DEV],
    [W2, TOK_A], [W2, DEV],
  ]);
  const x = ERC20.parseTransaction({ data: sends[0].tx.data });
  assert.equal(x.name, 'transfer');
  assert.equal(x.args[0], DEV);
  assert.equal(x.args[1], 5n);
  assert.equal(sends[0].tx.gasLimit, 125000n);
});

test('the HYPE sweep tx is a function of the fees: value = balance - 21000 x maxFeePerGas, gas 21000', async () => {
  const { ctx, sends, handle, keystore } = setup({ tokens: [], hypeBal: { [W1]: 10n ** 18n } });
  await runSweep(ctx, handle, { keystore });
  assert.equal(sends.length, 1);
  assert.equal(sends[0].tx.to, DEV);
  assert.equal(sends[0].tx.value, 10n ** 18n - 21000n * 10n);
  assert.equal(sends[0].tx.gasLimit, 21000n);
});

test('a base-fee rise between the check and the signing throws instead of signing a negative value', async () => {
  let captured;
  const { ctx, handle, keystore } = setup({ tokens: [], hypeBal: { [W1]: 21000n * 10n + 1n } });
  ctx.sender.send = async (o) => { captured = o.tx; };
  await runSweep(ctx, handle, { keystore });
  assert.equal(typeof captured, 'function');
  assert.equal(captured({ maxFeePerGas: 10n }).value, 1n);
  assert.throws(() => captured({ maxFeePerGas: 11n }), /balance no longer covers gas/);
  assert.throws(() => captured({ maxFeePerGas: 10n * 1000n }), /balance no longer covers gas/);
});

test('zero token balance has no token step; a HYPE balance below the gas has no hype step and no send', async () => {
  const { ctx, sends, handle, keystore, job } = setup({ hypeBal: { [W1]: 21000n * 10n } });
  await runSweep(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
  assert.deepEqual(Object.keys(job.steps), []);
});

test('the HYPE balance is read after the token steps land', async () => {
  const { ctx, handle, keystore, read } = setup({ hypeBal: { [W1]: 10n ** 18n }, tokBal: { [TOK_A]: { [W1]: 5n } } });
  await runSweep(ctx, handle, { keystore });
  const seq = read.calls.map((c) => c.method);
  assert.ok(seq.indexOf('eth_getBalance') > seq.indexOf('SEND'), seq.join(','));
});

test('stop: no later wallet is swept once shouldStop turns true', async () => {
  const { ctx, sends, handle, keystore } = setup({
    walletIds: ['w1', 'w2'], tokens: [], hypeBal: { [W1]: 10n ** 18n, [W2]: 10n ** 18n }, stopAfter: 1,
  });
  await runSweep(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.from), [W1]);
});

test('resume: a mined token step is not swept twice, and nothing is re-planned from balances', async () => {
  const { ctx, sends, handle, keystore } = setup({
    tokens: [TOK_A], hypeBal: { [W1]: 10n ** 18n }, tokBal: { [TOK_A]: { [W1]: 5n } },
    steps: { [`token:${TOK_A}:w1`]: { status: 'mined', hash: '0xold', nonce: 1 } },
  });
  await runSweep(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => s.tx.to), [DEV]);
});

test('resume: a mined hype step is not swept again even though a balance remains', async () => {
  const { ctx, sends, handle, keystore } = setup({
    tokens: [], hypeBal: { [W1]: 10n ** 18n },
    steps: { 'hype:w1': { status: 'mined', hash: '0xold', nonce: 1 } },
  });
  await runSweep(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
});

test('resume: a pending hype step is resent as the same raw tx, not re-signed', async () => {
  const { ctx, sends, handle, keystore } = setup({
    tokens: [], hypeBal: { [W1]: 0n },
    steps: { 'hype:w1': { status: 'sent', raw: '0xraw0', hash: '0xold', nonce: 4, kind: 'transfer', from: W1 } },
  });
  await runSweep(ctx, handle, { keystore });
  assert.deepEqual(sends, [{ from: W1, resent: true, kind: 'transfer' }]);
});

test('resume: a dropped step is never signed again', async () => {
  const { ctx, sends, handle, keystore } = setup({
    tokens: [], hypeBal: { [W1]: 10n ** 18n },
    steps: { 'hype:w1': { status: 'dropped', raw: '0xraw0', hash: '0xold', nonce: 4 } },
  });
  await runSweep(ctx, handle, { keystore });
  assert.equal(sends.length, 0);
});

// ---- scopes: the transfer scope sweeps back to its SOURCE wallet ----
const { SCOPES } = require('../wallets/scopes');
keys.src = new Wallet(`0x${'44'.repeat(32)}`);
const SRC = keys.src.address;
const scopedKeystore = (keystore) => ({
  ...keystore,
  walletWithRole: (role) => (role === 'source' ? { id: 'src', address: SRC } : role === 'dev' ? { id: 'dev', address: DEV } : null),
});

test('transfer scope: tokens and HYPE go to the source wallet, never the dev wallet', async () => {
  const { ctx, sends, handle, keystore } = setup({ hypeBal: { [W1]: 10n ** 18n }, tokBal: { [TOK_A]: { [W1]: 5n } } });
  await runSweep(ctx, handle, { keystore: scopedKeystore(keystore), scope: SCOPES.transfer });
  assert.deepEqual(sends.map((s) => [s.from, s.tx.to]), [[W1, TOK_A], [W1, SRC]]);
  assert.equal(ERC20.parseTransaction({ data: sends[0].tx.data }).args[0], SRC);
  assert.ok(sends.every((s) => s.tx.to !== DEV));
});

test('launch scope passed explicitly sweeps to the dev wallet', async () => {
  const { ctx, sends, handle, keystore } = setup({ tokens: [], hypeBal: { [W1]: 10n ** 18n } });
  await runSweep(ctx, handle, { keystore: scopedKeystore(keystore), scope: SCOPES.launch });
  assert.deepEqual(sends.map((s) => s.tx.to), [DEV]);
});

test('transfer scope with no source wallet throws a 404 and sweeps nothing', async () => {
  const { ctx, sends, handle, keystore } = setup({ hypeBal: { [W1]: 10n ** 18n } });
  await assert.rejects(runSweep(ctx, handle, { keystore: { ...keystore, walletWithRole: () => null }, scope: SCOPES.transfer }), (e) => e.status === 404);
  assert.equal(sends.length, 0);
});
