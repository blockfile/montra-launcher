'use strict';
// The fund job over the real send layer: createSender, createNonces, createReceipts and the
// scheduler, against a fake chain in virtual time. No stubbed sender.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Wallet, getAddress } = require('ethers');
const { runFund } = require('./fund');
const { assertNoPendingSends } = require('./pending');
const { createJobStore } = require('./store');
const { createSender } = require('../send/sender');
const { createNonces } = require('../send/nonces');
const { createReceipts } = require('../send/receipts');
const { createScheduler } = require('../send/scheduler');
const { RpcError } = require('../rpc/client');
const { fakeChain } = require('../../test/helpers/fakeChain');
const { virtualClock } = require('../../test/helpers/virtualClock');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'montra-fund-sender-'));
const HYPE0 = '0x0000000000000000000000000000000000000000';
const DEV = new Wallet(`0x${'11'.repeat(32)}`);
const W = { w1: new Wallet(`0x${'22'.repeat(32)}`), w2: new Wallet(`0x${'33'.repeat(32)}`) };
const target = (id, wei) => ({ walletId: id, address: W[id].address, hypeWei: String(wei), quoteWei: '0' });

function realSetup({ onSend, targets = [target('w1', 10n ** 16n), target('w2', 2n * 10n ** 16n)] } = {}) {
  const clock = virtualClock(1_800_000_000_000);
  const chain = fakeChain({ now: clock.now, onSend });
  const scheduler = createScheduler({ now: clock.now, sleep: clock.sleep });
  const receipts = createReceipts({ rpc: chain.rpc, sleep: clock.sleep, now: clock.now });
  const nonces = createNonces({ rpc: chain.rpc });
  const sender = createSender({ rpc: chain.rpc, scheduler, receipts, nonces, dryRun: false, sleep: clock.sleep });
  const store = createJobStore({ dir: fs.mkdtempSync(path.join(TMP, 'jobs-')), now: clock.now });
  const created = store.create('u', 'fund', { quote: HYPE0, mode: 'exact', approveQuote: false, targets, dryRun: false });
  store.update('u', created.id, (j) => { j.status = 'running'; });
  const handle = {
    id: created.id,
    get: () => store.get('u', created.id),
    update: (m) => store.update('u', created.id, m),
    shouldStop: () => false,
    log: (message) => store.update('u', created.id, (j) => { j.log.push({ at: clock.now(), message }); }),
  };
  const ctx = { read: chain.rpc, sender, scheduler, now: clock.now, sleep: clock.sleep, jobs: store, montra: { addresses: async () => ({ router: '0x00000000000000000000000000000000000000d1' }) } };
  const keystore = { devWallet: () => ({ id: 'dev', address: DEV.address }), signer: (id) => (id === 'dev' ? DEV : W[id]) };
  return { clock, chain, ctx, handle, job: () => handle.get(), run: () => clock.run(runFund(ctx, handle, { keystore })) };
}
const transfers = (s) => s.chain.sent.filter((r) => r.from === DEV.address);

test('real sender: each target is paid once from the dev wallet, in order, at nonces 0 and 1, and every step is mined', async () => {
  const s = realSetup();
  await s.run();
  assert.deepEqual(transfers(s).map((r) => [getAddress(r.tx.to), r.tx.value, r.tx.nonce, r.tx.maxPriorityFeePerGas]), [
    [W.w1.address, 10n ** 16n, 0, 0n],
    [W.w2.address, 2n * 10n ** 16n, 1, 0n],
  ]);
  assert.ok(transfers(s)[1].at - transfers(s)[0].at >= 3100, 'the scheduler gap holds');
  for (const id of ['w1', 'w2']) {
    const step = s.job().steps[`hype:${id}`];
    assert.equal(step.status, 'mined');
    assert.equal(step.kind, 'transfer');
    assert.equal(step.from, DEV.address);
  }
});

test('real sender (I1): a send held by busy until the sender gives up is refused, not pending; it blocks nothing, and Resume pays it once', async () => {
  let busy = true;
  const s = realSetup({ targets: [target('w1', 10n ** 16n)], onSend: () => { if (busy) throw new RpcError({ code: -32005, message: 'busy', data: { montra: 'busy', retryAfter: 1 } }); } });
  await assert.rejects(s.run(), /Gave up after 8 attempts/);
  const step = s.job().steps['hype:w1'];
  assert.equal(step.status, 'refused');
  assert.equal(step.code, 'exhausted');
  assert.equal(s.chain.sent.length, 0);
  assert.equal(s.chain.attempts.length, 8);
  // Nothing from the dev wallet may still land, so the pending-send guard lets a new job start.
  await assertNoPendingSends(s.ctx, 'u', [DEV.address]);
  busy = false;
  await s.run();
  assert.equal(transfers(s).length, 1);
  assert.equal(s.job().steps['hype:w1'].status, 'mined');
});

test('real sender: a send that timed out but was taken is found by its receipt; nothing is signed twice', async () => {
  let first = true;
  const s = realSetup({ targets: [target('w1', 10n ** 16n)] });
  const take = s.chain.handlers.eth_sendRawTransaction;
  s.chain.handlers.eth_sendRawTransaction = (params) => {
    const hash = take(params);
    if (first) { first = false; throw new Error('The operation was aborted due to timeout'); }
    return hash;
  };
  await s.run();
  assert.equal(s.chain.attempts.length, 1, 'never sent again');
  assert.equal(new Set(s.chain.attempts.map((a) => a.hash)).size, 1);
  assert.equal(s.job().steps['hype:w1'].status, 'mined');
  assert.equal(s.job().steps['hype:w1'].hash, s.chain.attempts[0].hash);
});

test('real sender: a send left with no receipt fails unconfirmed and stays pending; Resume settles the same bytes, never a second payment', async () => {
  let land = false;
  const s = realSetup({ targets: [target('w1', 10n ** 16n)], onSend: () => (land ? null : { receipt: false }) });
  await assert.rejects(s.run(), /may still land/);
  const step = s.job().steps['hype:w1'];
  assert.equal(step.status, 'sent');
  assert.ok(step.raw);
  // It blocks the dev wallet while it may still land.
  await assert.rejects(assertNoPendingSends(s.ctx, 'u', [DEV.address]), (e) => e.status === 409 && e.message.includes(`Job ${s.handle.id}`));
  // It lands; Resume reads its receipt and records it, without sending anything new.
  land = true;
  s.chain.land(step.hash);
  await s.run();
  assert.equal(s.chain.attempts.length, 1);
  assert.equal(s.job().steps['hype:w1'].status, 'mined');
  assert.equal(s.job().steps['hype:w1'].hash, step.hash);
  await assertNoPendingSends(s.ctx, 'u', [DEV.address]);
});
