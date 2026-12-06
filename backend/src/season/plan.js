'use strict';

// The plan is the state. Starting a campaign rolls every dice once and writes the whole schedule
// out; the runner decides nothing later, it reads the list and sends what is due. After a restart
// there is no intent to infer: each transfer is done or it is not.
//
// Randomised, and why: the count per day (no daily rhythm), the amount at six decimals (no two
// wallets share a figure, none are round), the gap (no cadence).
//
// Ported from pons-launcher backend/src/v4/plan.js; amounts are HYPE, stored as wei strings.

const { parseUnits, formatUnits } = require('../../../shared/units');
const rng = require('./rng');

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = {
  days: 3,
  perDayMin: 10,
  perDayMax: 30,
  amountMin: '0.05',
  amountMax: '0.15',
  gapMinMs: 20 * 60_000,
  gapMaxMs: 4 * 3_600_000,
};

const LIMITS = { days: [1, 90], perDay: [1, 200], gapMs: [60_000, 24 * 3_600_000] };

// Amounts are drawn to six decimals; the smallest that survives is one millionth of a HYPE.
const AMOUNT_DECIMALS = 6;
const MIN_AMOUNT = '0.000001';
// How much of each day the transfers may occupy, so a day's last cannot meet the next day's first.
const DAY_FILL = 0.95;
// Relay's fee on Elysium is flat, about 0.000465 HYPE. The estimate rounds it up.
const RELAY_FEE_ESTIMATE_WEI = 500_000_000_000_000n;

const hypeWei = (text) => parseUnits(String(text), 18);
const hypeText = (weiValue) => formatUnits(BigInt(weiValue), 18, 18);

function num(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`expected a number, got "${value}"`);
  return n;
}

function amountString(value, what) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,18})?$/.test(raw)) throw new Error(`${what} must be a number of HYPE`);
  return raw;
}

// Can the densest day (perDayMax sends, each at least gapMinMs apart) fit inside DAY_FILL of a day?
const densityFits = (params) => params.perDayMax * params.gapMinMs <= DAY_MS * DAY_FILL;
const densityError = (params) => new Error(
  `gap minimum of ${params.gapMinMs}ms cannot fit ${params.perDayMax} sends inside one day; lower the per-day maximum or the gap minimum`,
);

// Validate and fill in a parameter set. Throws naming the field it refuses.
function normaliseParams(raw = {}) {
  const days = Math.round(num(raw.days, DEFAULTS.days));
  if (days < LIMITS.days[0] || days > LIMITS.days[1]) throw new Error(`days must be between ${LIMITS.days[0]} and ${LIMITS.days[1]}`);

  const perDayMin = Math.round(num(raw.perDayMin, DEFAULTS.perDayMin));
  const perDayMax = Math.round(num(raw.perDayMax, DEFAULTS.perDayMax));
  if (perDayMin < LIMITS.perDay[0] || perDayMax > LIMITS.perDay[1]) throw new Error(`per-day counts must be between ${LIMITS.perDay[0]} and ${LIMITS.perDay[1]}`);
  if (perDayMin > perDayMax) throw new Error('per-day minimum cannot exceed the maximum');

  const amountMin = amountString(raw.amountMin ?? DEFAULTS.amountMin, 'amount minimum');
  const amountMax = amountString(raw.amountMax ?? DEFAULTS.amountMax, 'amount maximum');
  // Positive after the six-decimal rounding amountFor applies, or every draw could be zero.
  if (hypeWei(Number(amountMin).toFixed(AMOUNT_DECIMALS)) <= 0n) throw new Error(`amount minimum must be at least ${MIN_AMOUNT} HYPE`);
  if (hypeWei(amountMin) > hypeWei(amountMax)) throw new Error('amount minimum cannot exceed the maximum');

  const gapMinMs = Math.round(num(raw.gapMinMs, DEFAULTS.gapMinMs));
  const gapMaxMs = Math.round(num(raw.gapMaxMs, DEFAULTS.gapMaxMs));
  if (gapMinMs < LIMITS.gapMs[0] || gapMaxMs > LIMITS.gapMs[1]) throw new Error(`gaps must be between ${LIMITS.gapMs[0]}ms and ${LIMITS.gapMs[1]}ms`);
  if (gapMinMs > gapMaxMs) throw new Error('gap minimum cannot exceed the maximum');

  // A real boolean: the params round-trip through JSON between preview and commit.
  const promptStart = raw.promptStart === true || raw.promptStart === 'true';
  const params = { days, perDayMin, perDayMax, amountMin, amountMax, gapMinMs, gapMaxMs, promptStart };
  if (!densityFits(params)) throw densityError(params);
  return params;
}

// Can this many wallets fit in this many days? Answered before anything is generated.
function feasible(walletCount, params) {
  const min = params.days * params.perDayMin;
  const max = params.days * params.perDayMax;
  if (walletCount > max) {
    return { ok: false, min, max, reason: `${walletCount} wallets will not fit in ${params.days} days at ${params.perDayMin}-${params.perDayMax} a day: the ceiling is ${max}. Raise the days, raise the daily maximum, or run fewer wallets.` };
  }
  if (walletCount < min) {
    return { ok: false, min, max, reason: `${walletCount} wallets is below the floor of ${min} for ${params.days} days at ${params.perDayMin} a day minimum. Lower the days or the daily minimum.` };
  }
  return { ok: true, min, max, reason: null };
}

// Split `total` across `days`, each inside [min, max], summing exactly.
function dailyCounts(total, params, r) {
  const counts = new Array(params.days).fill(params.perDayMin);
  let remaining = total - params.days * params.perDayMin;
  const room = params.perDayMax - params.perDayMin;
  while (remaining > 0) {
    const open = [];
    for (let d = 0; d < counts.length; d += 1) if (counts[d] - params.perDayMin < room) open.push(d);
    counts[r.pick(open)] += 1;
    remaining -= 1;
  }
  return counts;
}

// A random amount in range, quoted to six decimals.
function amountFor(params, r) {
  const min = Number(params.amountMin);
  const max = Number(params.amountMax);
  return (min + r.next() * (max - min)).toFixed(AMOUNT_DECIMALS);
}

// Shrink `gaps` toward `usable` without taking one below `floorMs`: only gaps with room above the
// floor absorb the reduction, in proportion to their room.
function squeezeGaps(gaps, floorMs, usable) {
  const total = gaps.reduce((a, b) => a + b, 0);
  if (total <= usable) return gaps;
  const excess = total - usable;
  let flexTotal = 0;
  const flexIdx = [];
  for (let i = 0; i < gaps.length; i += 1) {
    if (gaps[i] > floorMs) { flexIdx.push(i); flexTotal += gaps[i] - floorMs; }
  }
  if (flexTotal <= 0) return gaps; // unreachable past densityFits
  const reduceBy = Math.min(excess, flexTotal);
  for (const i of flexIdx) gaps[i] -= reduceBy * ((gaps[i] - floorMs) / flexTotal);
  return gaps;
}

// The send times for one day. The gap range is a distribution, not a guarantee: a dense day
// squeezes it, because the daily count is the figure that must hold.
function dayTimes(dayStart, count, params, r) {
  const gaps = [];
  for (let i = 0; i < count; i += 1) gaps.push(params.gapMinMs + r.next() * (params.gapMaxMs - params.gapMinMs));
  squeezeGaps(gaps, params.gapMinMs, DAY_MS * DAY_FILL);
  const total = gaps.reduce((a, b) => a + b, 0);
  // The day's run slides to a random offset in the slack, so a campaign does not start at the same
  // hour each day. promptStart (splits) drops the offset: a split should pay within minutes.
  const slack = params.promptStart ? 0 : Math.max(0, DAY_MS - total);
  let at = dayStart + Math.floor(r.next() * slack);
  const times = [];
  for (const gap of gaps) { at += Math.round(gap); times.push(at); }
  return times;
}

// Roll the whole campaign. The same seed, params, wallets and now give the same plan.
//   walletIds  each funded exactly once      addresses  walletId -> address
function generate({ walletIds, addresses, params, seed, now }) {
  if (!densityFits(params)) throw densityError(params);
  const check = feasible(walletIds.length, params);
  if (!check.ok) throw new Error(check.reason);

  const r = rng.make(seed);
  const counts = dailyCounts(walletIds.length, params, r);

  // Shuffle which wallet lands on which day, so creation order is not funding order.
  const pool = walletIds.slice();
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = r.int(0, i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const transfers = [];
  const byDay = [];
  let cursor = 0;
  for (let d = 0; d < params.days; d += 1) {
    const count = counts[d];
    const times = dayTimes(now + d * DAY_MS, count, params, r);
    const ids = pool.slice(cursor, cursor + count);
    cursor += count;
    let dayWei = 0n;
    ids.forEach((walletId, i) => {
      const amount = amountFor(params, r);
      const amountWei = hypeWei(amount);
      dayWei += amountWei;
      transfers.push({
        id: `${d + 1}-${i + 1}`,
        walletId,
        address: addresses[walletId],
        amountWei: amountWei.toString(),
        amount,
        dueAt: times[i],
        day: d + 1,
        status: 'pending',
        attempts: [],
        requestId: null,
        depositAddress: null,
        depositWei: null,
        quotedAt: null,
        step: null,
        sentAt: null,
        fundedAt: null,
        fillTxHashes: null,
        abandonedAt: null,
      });
    });
    byDay.push({ day: d + 1, count, totalWei: dayWei.toString() });
  }
  transfers.sort((a, b) => a.dueAt - b.dueAt);
  const totalWei = transfers.reduce((sum, t) => sum + BigInt(t.amountWei), 0n);
  return { seed, params, transfers, byDay, totalWei: totalWei.toString() };
}

// What the campaign costs the funder: not the sum of the amounts. An EXACT_OUTPUT order charges
// Relay's fee on the sender's side, and every deposit costs gas of its own.
function estimateCost(transfers, { feeWei = RELAY_FEE_ESTIMATE_WEI, gasWei = 0n } = {}) {
  const depositsWei = transfers.reduce((sum, t) => sum + BigInt(t.amountWei), 0n);
  const feesWei = BigInt(feeWei) * BigInt(transfers.length);
  const totalGasWei = BigInt(gasWei) * BigInt(transfers.length);
  const totalWei = depositsWei + feesWei + totalGasWei;
  return { depositsWei: depositsWei.toString(), feesWei: feesWei.toString(), gasWei: totalGasWei.toString(), totalWei: totalWei.toString() };
}

module.exports = {
  DAY_MS, DEFAULTS, LIMITS, AMOUNT_DECIMALS, MIN_AMOUNT, RELAY_FEE_ESTIMATE_WEI,
  normaliseParams, feasible, generate, estimateCost, hypeWei, hypeText,
  _private: { dailyCounts, dayTimes, amountFor, squeezeGaps, densityFits },
};
