'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, Transaction, keccak256 } = require('ethers');
const { createSender, SendError } = require('./sender');
const { createNonces } = require('./nonces');
const { RpcError } = require('../rpc/client');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { fakeClock } = require('../../test/helpers/clock');

const KEY = '0x' + '11'.repeat(32);
const TO = '0x00000000000000000000000000000000000000c0';

function setup({ sendHandler, receipt = { status: '0x1' }, dryRun = false, count = '0x0', lookup, scheduler, receipts } = {}) {
  const c = fakeClock(0);
  const sent = [];
  const sleeps = [];
  const rpc = fakeRpc({
    eth_getBlockByNumber: () => ({ baseFeePerGas: '0x1dcd6500' }),
    eth_getTransactionCount: () => count,
    eth_sendRawTransaction: (params) => { sent.push(params[0]); return sendHandler ? sendHandler(params[0], sent.length) : keccak256(params[0]); },
    eth_getTransactionReceipt: ([h]) => (lookup ? lookup(h) : { transactionHash: h, ...receipt }),
  });
  const sl = scheduler || { acquire: async () => {} };
  const rc = receipts || { wait: async (h) => ({ transactionHash: h, ...receipt }) };
  const sleep = async (ms) => { sleeps.push(ms); return c.sleep(ms); };
  const sender = createSender({ rpc, scheduler: sl, receipts: rc, nonces: createNonces({ rpc }), dryRun, sleep });
  return { sender, sent, sleeps, rpc, clock: c, wallet: new Wallet(KEY) };
}

const refuse = (data, code = -32005) => new RpcError({ code, data });

test('signs a complete type-2 transaction with tip 0 and persists before sending', async () => {
  const { sender, sent, wallet } = setup();
  const records = [];
  const out = await sender.send({ wallet, tx: { to: TO, value: 5n, gasLimit: 21000n }, kind: 'transfer', persist: async (r) => records.push(r) });
  const tx = Transaction.from(sent[0]);
  assert.equal(tx.type, 2);
  assert.equal(tx.chainId, 99901n);
  assert.equal(tx.maxPriorityFeePerGas, 0n);
  assert.equal(tx.maxFeePerGas, 1_000_000_000n);
  assert.equal(tx.gasLimit, 21000n);
  assert.equal(tx.nonce, 0);
  assert.equal(tx.from, wallet.address);
  assert.deepEqual(records.map((r) => r.status), ['signed', 'sent', 'mined']);
  assert.equal(records[0].raw, sent[0]);
  assert.equal(out.hash, keccak256(sent[0]));
});

test('dry run signs and returns without broadcasting', async () => {
  const { sender, sent, wallet } = setup({ dryRun: true });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(out.dryRun, true);
  assert.equal(sent.length, 0);
});

test('dry run returns right after signing: no scheduler slot, no send, signed persisted', async () => {
  let slots = 0;
  const { sender, rpc, wallet } = setup({ dryRun: true, scheduler: { acquire: async () => { slots += 1; } } });
  const records = [];
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n }, persist: async (r) => records.push(r) });
  assert.equal(slots, 0);
  assert.equal(rpc.calls.filter((c) => c.method === 'eth_sendRawTransaction').length, 0);
  assert.deepEqual(records.map((r) => r.status), ['signed']);
  assert.equal(out.raw, records[0].raw);
});

test('a wait refusal resends the identical bytes after retryAfter', async () => {
  const { sender, sent, wallet, clock } = setup({ sendHandler: (raw, n) => { if (n === 1) throw refuse({ montra: 'busy', retryAfter: 4 }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.ok(clock.now() >= 4000);
});

test('a negative retryAfter sleeps 1 s', async () => {
  const { sender, sent, sleeps, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw refuse({ montra: 'busy', retryAfter: -1 }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.deepEqual(sleeps, [1000]);
  assert.equal(sent.length, 2);
});

test('a huge retryAfter sleeps 120 s', async () => {
  const { sender, sleeps, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw refuse({ montra: 'busy', retryAfter: 100000 }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.deepEqual(sleeps, [120000]);
});

test('nonce-low re-signs at next', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw refuse({ montra: 'nonce-low', next: 7 }); return keccak256(raw); } });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(Transaction.from(sent[1]).nonce, 7);
  assert.equal(out.nonce, 7);
});

test('fee-low re-signs at the same nonce with the needed cap', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw refuse({ montra: 'fee-low', need: '0x77359400' }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  const [a, b] = sent.map((r) => Transaction.from(r));
  assert.equal(a.nonce, b.nonce);
  assert.equal(b.maxFeePerGas, 2_000_000_000n);
});

test('not-posted reconciles first: landed means no resend', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: () => { throw refuse({ montra: 'not-posted' }); } });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n }, reconcile: async () => 'landed' });
  assert.equal(sent.length, 1);
  assert.ok(out.receipt);
});

test('a timeout may have broadcast: the receipt is checked and the tx is not resent', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: () => { throw new Error('timeout'); } });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(sent.length, 1);
  assert.ok(out.receipt);
  assert.equal(out.hash, keccak256(sent[0]));
});

test('a timeout with no receipt resends the identical bytes', async () => {
  const { sender, sent, wallet } = setup({ lookup: () => null, sendHandler: (raw, n) => { if (n === 1) throw new Error('timeout'); return keccak256(raw); } });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.ok(out.receipt);
});

test('a timeout uses the reconcile callback when given, and absent means resend', async () => {
  let asked = 0;
  const { sender, sent, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw new Error('timeout'); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n }, reconcile: async () => { asked += 1; return 'absent'; } });
  assert.equal(asked, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
});

test('nonce-low after a maybe-sent timeout finds the earlier tx landed and does not re-sign', async () => {
  let lookups = 0;
  const { sender, sent, wallet } = setup({
    lookup: (h) => { lookups += 1; return lookups === 1 ? null : { transactionHash: h, status: '0x1' }; },
    sendHandler: (raw, n) => { if (n === 1) throw new Error('timeout'); throw refuse({ montra: 'nonce-low', next: 1 }); },
  });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(out.nonce, 0);
  assert.ok(out.receipt);
});

test('a receipt-wait failure is not treated as a refusal and nothing is resent', async () => {
  const { sender, sent, wallet } = setup({ receipts: { wait: async () => { throw new Error('no receipt for 0x after waiting'); } } });
  await assert.rejects(sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } }), /no receipt/);
  assert.equal(sent.length, 1);
});

test('each attempt acquires its own slot immediately before sending', async () => {
  const events = [];
  const scheduler = { acquire: async () => { events.push('slot'); } };
  const { sender, wallet } = setup({ scheduler, sendHandler: (raw, n) => { events.push('send'); if (n === 1) throw refuse({ montra: 'busy', retryAfter: 1 }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.deepEqual(events, ['slot', 'send', 'slot', 'send']);
});

test('gives up after maxAttempts instead of looping', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: () => { throw refuse({ montra: 'busy', retryAfter: 1 }); } });
  await assert.rejects(sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } }), (e) => e instanceof SendError && e.action === 'exhausted');
  assert.equal(sent.length, 8);
});

test('permanent refusals and reverts throw SendError with the decoded reason', async () => {
  const { sender, wallet } = setup({ sendHandler: () => { throw refuse({ montra: 'scope' }); } });
  await assert.rejects(sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } }), (e) => e instanceof SendError && e.action === 'permanent' && e.code === 'scope');
});

test('a reverted receipt throws and is persisted as reverted', async () => {
  const { sender, wallet } = setup({ receipt: { status: '0x0' } });
  const records = [];
  await assert.rejects(sender.send({ wallet, tx: { to: TO, gasLimit: 21000n }, persist: async (r) => records.push(r) }), (e) => e.action === 'reverted');
  assert.equal(records.at(-1).status, 'reverted');
});

test('sends from one account are serial', async () => {
  const { sender, sent, wallet } = setup();
  await Promise.all([1, 2, 3].map(() => sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } })));
  assert.deepEqual(sent.map((r) => Transaction.from(r).nonce), [0, 1, 2]);
});

test('tx may be a function of the fee fields (sweeps)', async () => {
  const { sender, sent, wallet } = setup();
  await sender.send({ wallet, tx: (fees) => ({ to: TO, gasLimit: 21000n, value: 10n ** 18n - 21000n * fees.maxFeePerGas }) });
  const tx = Transaction.from(sent[0]);
  assert.equal(tx.value, 10n ** 18n - 21000n * 1_000_000_000n);
});

test('resend sends the identical bytes, or just waits if it already has a receipt', async () => {
  const a = setup({ lookup: () => null });
  const first = await a.sender.send({ wallet: a.wallet, tx: { to: TO, gasLimit: 21000n } });
  const b = setup({ lookup: () => null });
  await b.sender.resend({ address: a.wallet.address, raw: first.raw, hash: first.hash, nonce: first.nonce });
  assert.deepEqual(b.sent, [first.raw]);
  const c = setup();
  const out = await c.sender.resend({ address: a.wallet.address, raw: first.raw, hash: first.hash, nonce: first.nonce });
  assert.equal(c.sent.length, 0);
  assert.ok(out.receipt);
});
