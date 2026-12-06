'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const plan = require('./plan');

const SEED = '00112233445566778899aabbccddeeff';
const ids = (n) => Array.from({ length: n }, (_, i) => `w${i}`);
const addrs = (list) => Object.fromEntries(list.map((id, i) => [id, `0x${String(i).padStart(40, '0')}`]));
const gen = (n, raw = {}, now = 1_700_000_000_000) => {
  const walletIds = ids(n);
  return plan.generate({ walletIds, addresses: addrs(walletIds), params: plan.normaliseParams(raw), seed: SEED, now });
};

test('the defaults are HYPE amounts of 0.05 to 0.15 over three days', () => {
  const p = plan.normaliseParams({});
  assert.deepEqual(p, { days: 3, perDayMin: 10, perDayMax: 30, amountMin: '0.05', amountMax: '0.15', gapMinMs: 1_200_000, gapMaxMs: 14_400_000, promptStart: false });
});

test('the same seed, params, wallets and now give the same plan; another seed another plan', () => {
  assert.deepEqual(gen(40), gen(40));
  const walletIds = ids(40);
  const other = plan.generate({ walletIds, addresses: addrs(walletIds), params: plan.normaliseParams({}), seed: 'ffeeddccbbaa99887766554433221100', now: 1_700_000_000_000 });
  assert.notDeepEqual(other.transfers.map((t) => t.dueAt), gen(40).transfers.map((t) => t.dueAt));
});

test('every wallet is paid exactly once, inside the amount range, at six decimals, in due order', () => {
  const out = gen(60);
  assert.equal(out.transfers.length, 60);
  assert.equal(new Set(out.transfers.map((t) => t.walletId)).size, 60);
  for (const t of out.transfers) {
    assert.match(t.amount, /^\d+\.\d{6}$/);
    assert.equal(t.amountWei, plan.hypeWei(t.amount).toString());
    assert.ok(BigInt(t.amountWei) >= plan.hypeWei('0.05') && BigInt(t.amountWei) <= plan.hypeWei('0.15'));
    assert.equal(t.status, 'pending');
  }
  const due = out.transfers.map((t) => t.dueAt);
  assert.deepEqual(due, [...due].sort((a, b) => a - b));
  assert.equal(new Set(due).size, due.length);
  assert.equal(out.totalWei, out.transfers.reduce((s, t) => s + BigInt(t.amountWei), 0n).toString());
  assert.equal(out.byDay.reduce((s, d) => s + d.count, 0), 60);
});

test('each day holds between the minimum and maximum, and stays inside its own day', () => {
  const now = 1_700_000_000_000;
  const out = gen(55, { days: 3, perDayMin: 10, perDayMax: 30 }, now);
  for (const d of out.byDay) assert.ok(d.count >= 10 && d.count <= 30);
  for (const t of out.transfers) {
    assert.ok(t.dueAt > now + (t.day - 1) * plan.DAY_MS && t.dueAt < now + t.day * plan.DAY_MS, `transfer ${t.id} left day ${t.day}`);
  }
});

test('gaps never go below the minimum, even on the densest day', () => {
  const out = gen(60, { days: 1, perDayMin: 60, perDayMax: 60, gapMinMs: 20 * 60_000, gapMaxMs: 4 * 3_600_000 });
  const due = out.transfers.map((t) => t.dueAt);
  for (let i = 1; i < due.length; i += 1) assert.ok(due[i] - due[i - 1] >= 20 * 60_000 - 1);
});

test('promptStart puts the first transfer one gap after now', () => {
  const now = 1_700_000_000_000;
  const out = gen(5, { days: 1, perDayMin: 5, perDayMax: 5, gapMinMs: 240_000, gapMaxMs: 480_000, promptStart: true }, now);
  assert.ok(out.transfers[0].dueAt - now <= 480_000);
});

test('feasibility names both directions', () => {
  const p = plan.normaliseParams({});
  assert.equal(plan.feasible(30, p).ok, true);
  assert.match(plan.feasible(91, p).reason, /ceiling is 90/);
  assert.match(plan.feasible(29, p).reason, /below the floor of 30/);
  assert.throws(() => gen(29), /below the floor/);
});

test('bad parameters are refused by name', () => {
  assert.throws(() => plan.normaliseParams({ days: 0 }), /days must be between 1 and 90/);
  assert.throws(() => plan.normaliseParams({ perDayMin: 5, perDayMax: 4 }), /per-day minimum cannot exceed/);
  assert.throws(() => plan.normaliseParams({ amountMin: '0.0000001' }), /at least 0.000001 HYPE/);
  assert.throws(() => plan.normaliseParams({ amountMin: '0.2', amountMax: '0.1' }), /amount minimum cannot exceed/);
  assert.throws(() => plan.normaliseParams({ amountMin: 'abc' }), /must be a number of HYPE/);
  assert.throws(() => plan.normaliseParams({ gapMinMs: 1000 }), /gaps must be between/);
  assert.throws(() => plan.normaliseParams({ perDayMax: 200, gapMinMs: 20 * 60_000 }), /cannot fit 200 sends/);
  assert.equal(plan.normaliseParams({ promptStart: 'false' }).promptStart, false);
});

test('the cost is deposits plus a Relay fee and gas per transfer', () => {
  const out = gen(30);
  const cost = plan.estimateCost(out.transfers, { gasWei: 1000n });
  assert.equal(cost.depositsWei, out.totalWei);
  assert.equal(cost.feesWei, (plan.RELAY_FEE_ESTIMATE_WEI * 30n).toString());
  assert.equal(cost.gasWei, '30000');
  assert.equal(cost.totalWei, (BigInt(out.totalWei) + plan.RELAY_FEE_ESTIMATE_WEI * 30n + 30000n).toString());
});
