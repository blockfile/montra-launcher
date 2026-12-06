'use strict';
// The campaign runner, driven by a fake clock, a fake sender and a fake Relay. These tests pin
// what keeps a weeks-long campaign from losing or doubling money.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Wallet, getAddress } = require('ethers');
const { createStores } = require('./store');
const { createSeasonRunner } = require('./runner');
const plan = require('./plan');
const { fakeFetch } = require('../../test/helpers/fakeFetch');

const BASE = 'https://relay.test';
const SEED = '00112233445566778899aabbccddeeff';
const FUNDER = new Wallet(`0x${'11'.repeat(32)}`);
const FUNDER2 = new Wallet(`0x${'12'.repeat(32)}`);
const seedWallet = (i) => new Wallet(`0x${String(i + 1).padStart(2, '0').repeat(32)}`.replace(/^0x(..)/, '0x7$1'.slice(0, 4))).address;
const DEPOSIT = getAddress('0x0042f0d087c59427c74321f2cfdce1690696509d');
const FEE = 464718758619680n;
const START = 1_700_000_000_000;

class SendError extends Error {
  constructor(message, extra) { super(message); this.name = 'SendError'; Object.assign(this, extra); }
}

// opts: n seeds, params, dryRun, quote(body, i) -> {http} | overrides, status(requestId, i) -> answer,
// send(i, call) -> 'ok' | Error to throw (after persisting 'signed' unless error.beforeSign)
function setup({ n = 3, params = { days: 1, perDayMin: 1, perDayMax: 10, gapMinMs: 60_000, gapMaxMs: 120_000, promptStart: true }, dryRun = false, quote = () => ({}), status = () => 'success', send = () => 'ok', receipt = () => null, dataDir } = {}) {
  let t = START;
  let seq = 0;
  const timers = [];
  const setTimeoutFn = (fn, ms) => { const h = { fn, at: t + ms, seq: seq++, live: true }; timers.push(h); return h; };
  const clearTimeoutFn = (h) => { if (h) h.live = false; };
  const sleeps = [];
  const calls = { quotes: [], statuses: [], sends: [], resends: [], receipts: [] };
  const activity = [];
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'season-run-'));
  const stores = createStores({ dataDir: dir, now: () => t });

  const fetchImpl = fakeFetch([
    (url, init) => {
      if (!url.startsWith(`${BASE}/quote/`)) return undefined;
      const body = JSON.parse(init.body);
      const i = calls.quotes.length;
      calls.quotes.push({ at: t, body });
      const o = quote(body, i) || {};
      if (o.http) return { status: o.http, json: { message: o.message || 'rate limited' } };
      const amount = BigInt(body.amount);
      const requestId = o.requestId || `0x${String(i + 1).padStart(64, '0')}`;
      const tx = { from: o.from || body.user, to: DEPOSIT, data: '0x', value: (o.value ?? amount + FEE).toString(), chainId: 99901, gas: '21000' };
      return { json: { requestId, steps: [{ id: 'deposit', requestId, depositAddress: DEPOSIT, items: [{ data: tx }] }], details: { recipient: body.recipient, currencyOut: { amount: amount.toString() } } } };
    },
    (url) => {
      if (!url.startsWith(`${BASE}/intents/status/v3`)) return undefined;
      const requestId = new URL(url).searchParams.get('requestId');
      const i = calls.statuses.length;
      calls.statuses.push({ at: t, requestId });
      const s = status(requestId, i);
      if (s === 'success') return { json: { status: 'success', txHashes: [`0x${'f'.repeat(64)}`], refundFailReason: 'N/A' } };
      if (s === 'refund') return { json: { status: 'refund', txHashes: [], refundFailReason: 'N/A' } };
      if (s === 'failure') return { json: { status: 'failure', txHashes: [], refundFailReason: 'no route' } };
      return { json: { status: 'pending', txHashes: [] } };
    },
  ]);

  const sender = {
    async send({ wallet, tx, kind, persist }) {
      const i = calls.sends.length;
      const hash = `0x${String(i + 1).padStart(64, 'a')}`;
      const rec = { i, from: wallet.address, to: tx.to, value: tx.value, kind, at: t };
      calls.sends.push(rec);
      const verdict = send(i, rec);
      if (verdict instanceof Error && verdict.beforeSign) throw verdict;
      if (dryRun) { await persist({ status: 'signed', hash, nonce: i, dryRun: true }); return { dryRun: true, hash, nonce: i }; }
      await persist({ status: 'signed', raw: `0xraw${i}`, hash, nonce: i });
      if (verdict instanceof Error) throw verdict;
      await persist({ status: 'sent', raw: `0xraw${i}`, hash, nonce: i });
      await persist({ status: 'mined', raw: `0xraw${i}`, hash, nonce: i, receipt: { status: '0x1' } });
      return { hash, nonce: i };
    },
    async resend({ address, raw, hash, nonce, persist }) {
      calls.resends.push({ address, raw, hash, at: t });
      await persist({ status: 'mined', raw, hash, nonce, receipt: { status: '0x1' } });
      return { hash, nonce };
    },
  };

  const funders = [{ id: 'f1', address: FUNDER.address, role: 'funder' }, { id: 'f2', address: FUNDER2.address, role: 'funder' }];
  const keystore = {
    walletsWithRole: (role) => (role === 'funder' ? funders : []),
    signer: (id) => (id === 'f1' ? FUNDER : FUNDER2),
  };
  const config = { dryRun, chainId: 99901, relayApiUrl: BASE, relayWalletsPerMin: 4, relayQuoteGapMs: 4000, relayMaxFeeBps: 100, relayMaxFeeWei: 2_000_000_000_000_000n };
  const read = { call: async (method, [hash]) => { calls.receipts.push({ at: t, method, hash }); return receipt(hash); } };
  const ctx = { config, sender, read, fetchImpl, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } };
  const make = () => createSeasonRunner({
    ctx, stores, keystoreFor: () => keystore, setTimeoutFn, clearTimeoutFn,
    activityFor: () => ({ record: (kind, summary) => activity.push({ kind, summary }) }),
  });
  const runner = make();

  const campaign = (id = 'c1', { funderId = 'f1', count = n, kind = 'season' } = {}) => {
    const walletIds = Array.from({ length: count }, (_, i) => `${id}-s${i}`);
    const addresses = Object.fromEntries(walletIds.map((w, i) => [w, Wallet.createRandom().address]));
    const made = plan.generate({ walletIds, addresses, params: plan.normaliseParams(params), seed: SEED, now: t });
    return { id, name: `camp ${id}`, kind, funderId, funderAddress: funderId === 'f1' ? FUNDER.address : FUNDER2.address, ...made };
  };

  // Fire the earliest live timer (jumping the clock to it) and let its work finish.
  async function tick() {
    const live = timers.filter((h) => h.live).sort((a, b) => a.at - b.at || a.seq - b.seq);
    if (!live.length) return false;
    const h = live[0];
    h.live = false;
    t = Math.max(t, h.at);
    await h.fn();
    return true;
  }
  async function drain(max = 200) { for (let i = 0; i < max; i += 1) if (!(await tick())) return; throw new Error('timers never ran out'); }

  const store = stores.storeFor('u');
  return { runner, make, stores, store, calls, sleeps, activity, campaign, tick, drain, config, dir, now: () => t, advance: (ms) => { t += ms; }, liveTimers: () => timers.filter((h) => h.live).length };
}

const statuses = (h, id = 'c1') => h.store.get(id).transfers.map((x) => x.status);

test('a campaign funds every seed once Relay reports each fill, then completes', async () => {
  const h = setup();
  const view = h.runner.start('u', h.campaign());
  assert.equal(view.status, 'running');
  assert.equal(view.pending, 3);
  await h.drain();
  const c = h.store.get('c1');
  assert.equal(c.status, 'complete');
  assert.deepEqual(statuses(h), ['funded', 'funded', 'funded']);
  assert.equal(h.calls.sends.length, 3);
  for (const [i, tr] of c.transfers.entries()) {
    assert.equal(h.calls.sends[i].to, DEPOSIT);
    assert.equal(h.calls.sends[i].value, BigInt(tr.amountWei) + FEE);
    assert.equal(h.calls.sends[i].kind, 'transfer');
    assert.equal(tr.depositWei, (BigInt(tr.amountWei) + FEE).toString());
    assert.ok(tr.fundedAt && tr.sentAt && tr.requestId && tr.fillTxHashes.length);
    assert.equal(tr.step.status, 'mined');
  }
  assert.deepEqual(h.calls.quotes.map((q) => q.body.tradeType), ['EXACT_OUTPUT', 'EXACT_OUTPUT', 'EXACT_OUTPUT']);
  assert.equal(h.calls.quotes[0].body.refundTo, FUNDER.address);
  assert.equal(h.liveTimers(), 0);
});

test('sends happen at their planned times, never early', async () => {
  const h = setup();
  const c = h.campaign();
  const due = c.transfers.map((x) => x.dueAt);
  h.runner.start('u', c);
  await h.drain();
  assert.deepEqual(h.calls.sends.map((s) => s.at), due);
});

test('the Relay request is on record before anything is signed', async () => {
  let seen;
  const h = setup({ n: 1, send: () => { seen = JSON.parse(JSON.stringify(h.store.get('c1').transfers[0])); return 'ok'; } });
  h.runner.start('u', h.campaign());
  await h.drain();
  assert.ok(seen.requestId);
  assert.equal(seen.depositAddress, DEPOSIT);
  assert.equal(seen.status, 'pending');
});

test('a mined deposit is only deposited until Relay reports the fill', async () => {
  let fills = 0;
  const h = setup({ n: 1, status: () => (fills++ < 2 ? 'pending' : 'success') });
  h.runner.start('u', h.campaign());
  await h.tick();
  assert.deepEqual(statuses(h), ['deposited']);
  assert.equal(h.store.get('c1').status, 'running');
  await h.tick();
  assert.deepEqual(statuses(h), ['deposited']);
  await h.tick();
  assert.deepEqual(statuses(h), ['funded']);
  assert.equal(h.calls.sends.length, 1);
  assert.equal(h.calls.statuses[1].at - h.calls.statuses[0].at, 60_000);
  assert.equal(h.store.get('c1').status, 'complete');
});

test('a refund puts the seed back in the plan with a new quote, and counts as an attempt', async () => {
  let n = 0;
  const h = setup({ n: 1, status: () => (n++ === 0 ? 'refund' : 'success') });
  h.runner.start('u', h.campaign());
  await h.tick();
  const tr = h.store.get('c1').transfers[0];
  assert.equal(tr.status, 'pending');
  assert.equal(tr.requestId, null);
  assert.equal(tr.step, null);
  assert.match(tr.attempts[0].error, /Relay refunded/);
  assert.ok(tr.dueAt > h.now());
  await h.drain();
  assert.deepEqual(statuses(h), ['funded']);
  assert.equal(h.calls.quotes.length, 2);
  assert.equal(h.calls.sends.length, 2);
});

test('a Relay failure that cannot refund abandons the transfer and halts the campaign', async () => {
  const h = setup({ n: 2, status: () => 'failure' });
  h.runner.start('u', h.campaign());
  await h.tick();
  const c = h.store.get('c1');
  assert.equal(c.status, 'halted');
  assert.match(c.haltReason, /could not refund.*Contact Relay with request/);
  assert.equal(c.transfers[0].status, 'abandoned');
  assert.equal(h.liveTimers(), 0);
  assert.equal(h.calls.sends.length, 1);
});

test('a 429 on the quote uses no attempt and does not count toward the halt', async () => {
  const h = setup({ n: 1, quote: (body, i) => (i < 5 ? { http: 429 } : {}) });
  h.runner.start('u', h.campaign());
  const at = [];
  for (let i = 0; i < 5; i += 1) { await h.tick(); at.push(h.now()); }
  let c = h.store.get('c1');
  assert.equal(c.status, 'running');
  assert.equal(c.consecutiveFailures, 0);
  assert.deepEqual(c.transfers[0].attempts, []);
  assert.match(c.relayWait.error, /429/);
  // 60 s, then doubling, capped at ten minutes
  assert.deepEqual(at.slice(1).map((x, i) => x - at[i]), [60_000, 120_000, 240_000, 480_000]);
  await h.drain();
  c = h.store.get('c1');
  assert.equal(c.status, 'complete');
  assert.equal(c.relayWait, null);
  assert.equal(h.calls.sends.length, 1);
});

test('a refused quote is a failure: three in a row halt the campaign', async () => {
  const h = setup({ n: 5, quote: () => ({ http: 400, message: 'bad request' }) });
  h.runner.start('u', h.campaign());
  await h.drain();
  const c = h.store.get('c1');
  assert.equal(c.status, 'halted');
  assert.equal(c.consecutiveFailures, 3);
  assert.match(c.haltReason, /3 failures in a row.*bad request/);
  assert.equal(h.calls.sends.length, 0);
  assert.equal(h.liveTimers(), 0);
});

test('one transfer that fails three times is abandoned while the others carry on', async () => {
  let bad;
  const h = setup({ n: 4, quote: (body) => (body.recipient === bad ? { http: 400, message: 'no' } : {}) });
  const c0 = h.campaign();
  bad = c0.transfers[0].address;
  h.runner.start('u', c0);
  await h.drain();
  const c = h.store.get('c1');
  assert.equal(c.status, 'complete');
  assert.equal(c.transfers[0].status, 'abandoned');
  assert.equal(c.transfers[0].attempts.length, 3);
  assert.deepEqual(c.transfers.slice(1).map((x) => x.status), ['funded', 'funded', 'funded']);
});

test('a deposit Relay would overcharge for is refused before signing', async () => {
  const h = setup({ n: 1, quote: (body) => ({ value: BigInt(body.amount) + 10n ** 17n }) });
  h.runner.start('u', h.campaign());
  await h.tick();
  assert.equal(h.calls.sends.length, 0);
  assert.match(h.store.get('c1').transfers[0].attempts[0].error, /above the .* allowed/);
});

test('a send refused before it left is started over with a new quote', async () => {
  const h = setup({ n: 1, send: (i) => (i === 0 ? new SendError('insufficient funds', { action: 'funds', maybeSent: false }) : 'ok') });
  h.runner.start('u', h.campaign());
  await h.tick();
  const tr = h.store.get('c1').transfers[0];
  assert.equal(tr.step, null);
  assert.equal(tr.requestId, null);
  await h.drain();
  assert.equal(h.calls.quotes.length, 2);
  assert.equal(h.calls.resends.length, 0);
  assert.deepEqual(statuses(h), ['funded']);
});

test('a send whose outcome is unknown is resent with the same bytes, never quoted or signed again', async () => {
  const h = setup({ n: 1, send: () => new SendError('no receipt yet', { action: 'unconfirmed', maybeSent: true }) });
  h.runner.start('u', h.campaign());
  await h.tick();
  const tr = h.store.get('c1').transfers[0];
  assert.equal(tr.status, 'pending');
  assert.equal(tr.step.raw, '0xraw0');
  assert.ok(tr.requestId);
  await h.drain();
  assert.equal(h.calls.quotes.length, 1);
  assert.equal(h.calls.sends.length, 1);
  assert.deepEqual(h.calls.resends.map((r) => r.raw), ['0xraw0']);
  assert.deepEqual(statuses(h), ['funded']);
});

test('after a crash a signed deposit is resent as it is, and a mined one is not sent again', async () => {
  const h = setup({ n: 2 });
  const c = h.campaign();
  c.transfers[0].requestId = `0x${'9'.repeat(64)}`;
  c.transfers[0].step = { status: 'sent', raw: '0xcrashed', hash: `0x${'c'.repeat(64)}`, nonce: 4 };
  c.transfers[1].requestId = `0x${'8'.repeat(64)}`;
  c.transfers[1].step = { status: 'mined', raw: '0xdone', hash: `0x${'d'.repeat(64)}`, nonce: 5 };
  h.runner.start('u', c);
  await h.drain();
  assert.equal(h.calls.quotes.length, 0);
  assert.equal(h.calls.sends.length, 0);
  assert.deepEqual(h.calls.resends.map((r) => r.raw), ['0xcrashed']);
  assert.deepEqual(statuses(h), ['funded', 'funded']);
});

test('a dry run ends simulated, never funded, and asks Relay for no status', async () => {
  const h = setup({ dryRun: true });
  h.runner.start('u', h.campaign());
  await h.drain();
  const c = h.store.get('c1');
  assert.equal(c.dryRun, true);
  assert.equal(c.status, 'complete');
  assert.deepEqual(statuses(h), ['simulated', 'simulated', 'simulated']);
  assert.equal(h.calls.statuses.length, 0);
  assert.ok(c.transfers.every((x) => !x.fundedAt && !x.step.raw));
});

test('a campaign is never resumed in the other mode', async () => {
  const h = setup({ dryRun: true });
  h.runner.start('u', h.campaign());
  h.runner.pause('u', 'c1');
  h.config.dryRun = false;
  assert.throws(() => h.runner.resume('u', 'c1'), (e) => e.status === 409 && /not continued in the other mode/.test(e.message));
  // and at boot it is parked, not run
  h.store.update('c1', { status: 'running' });
  const fresh = h.make();
  const out = fresh.resumeAll();
  assert.equal(out.resumed.length, 0);
  assert.equal(h.store.get('c1').status, 'paused');
  assert.match(h.store.get('c1').pauseReason, /dry run/);
});

test('one running campaign per funder; another funder runs beside it', async () => {
  const h = setup();
  h.runner.start('u', h.campaign('c1'));
  assert.throws(() => h.runner.start('u', h.campaign('c2')), (e) => e.status === 409 && /already running campaign "camp c1"/.test(e.message));
  assert.equal(h.store.get('c2'), null);
  h.runner.start('u', h.campaign('c3', { funderId: 'f2' }));
  await h.drain();
  assert.equal(h.store.get('c1').status, 'complete');
  assert.equal(h.store.get('c3').status, 'complete');
});

test('a seed is claimed by one season campaign, ever; a split claims nothing', async () => {
  const h = setup();
  const a = h.campaign('c1');
  h.runner.start('u', a);
  h.runner.cancel('u', 'c1');
  const b = h.campaign('c2', { funderId: 'f2' });
  b.transfers[0].walletId = a.transfers[0].walletId;
  assert.throws(() => h.runner.start('u', b), (e) => e.status === 409 && /already claimed/.test(e.message));
  const split = h.campaign('c4', { funderId: 'f2', kind: 'split' });
  split.transfers[0].walletId = a.transfers[1].walletId;
  assert.equal(h.runner.start('u', split).kind, 'split');
});

test('quotes across campaigns share one slot, 15 seconds apart', async () => {
  const h = setup({ n: 1, params: { days: 1, perDayMin: 1, perDayMax: 10, gapMinMs: 60_000, gapMaxMs: 60_000, promptStart: true } });
  h.runner.start('u', h.campaign('c1'));
  h.runner.start('u', h.campaign('c2', { funderId: 'f2' }));
  await h.drain();
  assert.equal(h.calls.quotes.length, 2);
  assert.ok(h.calls.quotes[1].at - h.calls.quotes[0].at >= 15_000);
});

test('pause stops sends but still sees a deposit through to its fill; resume carries on', async () => {
  let ready = false;
  const h = setup({ n: 2, status: () => (ready ? 'success' : 'pending') });
  h.runner.start('u', h.campaign());
  await h.tick();
  assert.deepEqual(statuses(h), ['deposited', 'pending']);
  h.runner.pause('u', 'c1');
  ready = true;
  await h.drain();
  assert.deepEqual(statuses(h), ['funded', 'pending']);
  assert.equal(h.store.get('c1').status, 'paused');
  assert.equal(h.calls.sends.length, 1);
  h.runner.resume('u', 'c1');
  await h.drain();
  assert.equal(h.store.get('c1').status, 'complete');
});

test('cancel is final, sends nothing more, and still records the fill of a deposit already made', async () => {
  let ready = false;
  const h = setup({ n: 2, status: () => (ready ? 'success' : 'pending') });
  h.runner.start('u', h.campaign());
  await h.tick();
  h.runner.cancel('u', 'c1');
  ready = true;
  await h.drain();
  assert.deepEqual(statuses(h), ['funded', 'pending']);
  assert.equal(h.store.get('c1').status, 'cancelled');
  assert.equal(h.calls.sends.length, 1);
  assert.throws(() => h.runner.resume('u', 'c1'), /cancelled and cannot be resumed/);
  assert.throws(() => h.runner.pause('u', 'c1'), /was cancelled/);
});

test('a refund seen after a cancel does not un-cancel the campaign', async () => {
  let verdict = 'pending';
  const h = setup({ n: 1, status: () => verdict });
  h.runner.start('u', h.campaign());
  await h.tick();
  h.runner.cancel('u', 'c1');
  verdict = 'refund';
  await h.drain();
  const c = h.store.get('c1');
  assert.equal(c.status, 'cancelled');
  assert.equal(c.transfers[0].status, 'pending');
  assert.equal(h.calls.sends.length, 1);
});

test('complete campaigns refuse resume and cancel; unknown ids are 404', async () => {
  const h = setup({ n: 1 });
  h.runner.start('u', h.campaign());
  await h.drain();
  assert.throws(() => h.runner.resume('u', 'c1'), /already complete/);
  assert.throws(() => h.runner.cancel('u', 'c1'), /already complete/);
  assert.throws(() => h.runner.pause('u', 'nope'), (e) => e.status === 404);
});

test('a backlog is spread into the future, never sent in a burst', async () => {
  const h = setup({ n: 4 });
  h.runner.start('u', h.campaign());
  h.runner.pause('u', 'c1');
  h.advance(6 * 3_600_000);
  const resumedAt = h.now();
  h.runner.resume('u', 'c1');
  const due = h.store.get('c1').transfers.map((x) => x.dueAt).sort((a, b) => a - b);
  assert.ok(due[0] >= resumedAt + 60_000);
  for (let i = 1; i < due.length; i += 1) assert.ok(due[i] - due[i - 1] >= 60_000);
  await h.drain();
  assert.deepEqual(h.calls.sends.map((s) => s.at), due);
});

test('boot re-arms running campaigns; two on one funder leave the later one paused', async () => {
  const h = setup({ n: 2 });
  h.runner.start('u', h.campaign('c1'));
  h.runner.stop();
  const second = h.campaign('c2');
  h.store.create({ ...second, status: 'running', dryRun: false, startedAt: new Date(h.now() + 1000).toISOString() });
  h.advance(3 * 3_600_000);
  const fresh = h.make();
  const out = fresh.resumeAll();
  assert.deepEqual(out.resumed.map((v) => v.id), ['c1']);
  assert.deepEqual(out.parked.map((v) => v.id), ['c2']);
  assert.match(h.store.get('c2').pauseReason, /already running campaign "camp c1"/);
  assert.ok(h.store.get('c1').transfers.every((x) => x.dueAt > h.now()));
  await h.drain();
  assert.equal(h.store.get('c1').status, 'complete');
  assert.equal(h.calls.sends.length, 2);
});

test('the status view counts every state', async () => {
  const h = setup({ n: 3 });
  h.runner.start('u', h.campaign());
  await h.tick();
  const v = h.runner.status('u', 'c1');
  assert.equal(v.total, 3);
  assert.equal(v.funded, 1);
  assert.equal(v.pending, 2);
  assert.equal(v.armed, true);
  assert.equal(v.inFlight, false);
  assert.equal(v.nextDueAt, h.store.get('c1').transfers[1].dueAt);
  assert.equal(h.runner.status('u', 'nope'), null);
});

test('a halted campaign still follows a deposit already made to its fill', async () => {
  let ready = false;
  const h = setup({ n: 4, status: () => (ready ? 'success' : 'pending'), quote: (body, i) => (i === 0 ? {} : { http: 400, message: 'no' }) });
  h.runner.start('u', h.campaign());
  for (let i = 0; i < 40 && h.store.get('c1').status === 'running'; i += 1) await h.tick();
  assert.equal(h.store.get('c1').status, 'halted');
  assert.equal(statuses(h)[0], 'deposited');
  ready = true;
  await h.drain();
  assert.equal(statuses(h)[0], 'funded');
  assert.equal(h.store.get('c1').status, 'halted');
  assert.equal(h.calls.sends.length, 1);
});

test('cancelled with a send of unknown outcome: nothing is resent, and a deposit that did land is followed to its fill', async () => {
  let landed = false;
  const h = setup({ n: 2, send: () => new SendError('no receipt yet', { action: 'unconfirmed', maybeSent: true }), receipt: () => (landed ? { status: '0x1' } : null) });
  h.runner.start('u', h.campaign());
  await h.tick();
  h.runner.cancel('u', 'c1');
  await h.tick();
  await h.tick();
  assert.deepEqual(statuses(h), ['pending', 'pending']);
  assert.equal(h.calls.receipts.length, 2);
  assert.equal(h.calls.receipts[1].at - h.calls.receipts[0].at, 60_000);
  landed = true;
  await h.drain();
  assert.deepEqual(statuses(h), ['funded', 'pending']);
  assert.equal(h.store.get('c1').status, 'cancelled');
  assert.equal(h.calls.resends.length, 0);
  assert.equal(h.calls.sends.length, 1);
});

test('the receipt watch of a stopped campaign gives up after half an hour, and a reverted deposit is cleared', async () => {
  const h = setup({ n: 1, send: () => new SendError('no receipt yet', { action: 'unconfirmed', maybeSent: true }) });
  h.runner.start('u', h.campaign());
  await h.tick();
  h.runner.pause('u', 'c1');
  const from = h.now();
  await h.drain();
  assert.ok(h.now() - from <= 31 * 60_000);
  assert.equal(h.store.get('c1').transfers[0].step.gaveUp, true);
  assert.equal(h.liveTimers(), 0);
  // a resume resends the same bytes
  h.runner.resume('u', 'c1');
  await h.drain();
  assert.deepEqual(h.calls.resends.map((r) => r.raw), ['0xraw0']);
  assert.deepEqual(statuses(h), ['funded']);

  const g = setup({ n: 1, send: () => new SendError('no receipt yet', { action: 'unconfirmed', maybeSent: true }), receipt: () => ({ status: '0x0' }) });
  g.runner.start('u', g.campaign());
  await g.tick();
  g.runner.cancel('u', 'c1');
  await g.drain();
  const t = g.store.get('c1').transfers[0];
  assert.deepEqual([t.status, t.step, t.requestId], ['pending', null, null]);
});
