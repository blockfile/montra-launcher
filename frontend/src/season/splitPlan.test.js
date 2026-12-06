import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dealRoundRobin, positiveWei, splitCeilingWei, splitName, splitParams, splitSizing } from './splitPlan.js';

test('the default sizing: 4 seeds at the plan maximum, plus 0.001 HYPE a seed', () => {
  const s = splitSizing({ fallbackMax: '0.15' });
  // 4 * 0.15 + 4 * 0.001 = 0.604; * 1.18 = 0.71272
  assert.equal(s.seeds, 4);
  assert.equal(s.seedMax, '0.15');
  assert.equal(s.usedFallback, true);
  assert.equal(s.amountMin, '0.604');
  assert.equal(s.amountMax, '0.71272');
});

test('a typed maximum wins over the plan default', () => {
  const s = splitSizing({ seedsPer: 10, seedMax: '0.05', fallbackMax: '0.15' });
  // 10 * 0.05 + 10 * 0.001 = 0.51; * 1.18 = 0.6018
  assert.equal(s.usedFallback, false);
  assert.equal(s.amountMin, '0.51');
  assert.equal(s.amountMax, '0.6018');
});

test('amounts are rounded up to six places, never below the worst case', () => {
  const s = splitSizing({ seedsPer: 3, seedMax: '0.0333333', fallbackMax: '0.15' });
  // 3 * 0.0333333 + 0.003 = 0.1029999 -> 0.103
  assert.equal(s.amountMin, '0.103');
  assert.ok(BigInt(s.perFunderWei) >= 3n * positiveWei('0.0333333') + 3n * 10n ** 15n);
  assert.match(s.amountMax, /^\d+(\.\d{1,6})?$/);
  assert.ok(BigInt(s.maxWei) > BigInt(s.perFunderWei));
});

test('a blank, zero or malformed field falls back; the seed count is at least one', () => {
  for (const bad of ['', '0', 'abc', '-1', '1e3', null, undefined]) {
    assert.equal(splitSizing({ seedMax: bad, fallbackMax: '0.15' }).seedMax, '0.15', String(bad));
  }
  assert.equal(splitSizing({ seedsPer: 0 }).seeds, 1);
  assert.equal(splitSizing({ seedsPer: 'x' }).seeds, 1);
  assert.equal(splitSizing({ seedsPer: '7.4' }).seeds, 7);
});

test('split params: one day, every target on it, 4 to 8 minutes apart, a prompt start', () => {
  const sizing = splitSizing({ fallbackMax: '0.15' });
  assert.deepEqual(splitParams(24, sizing), {
    days: 1,
    perDayMin: 24,
    perDayMax: 24,
    amountMin: '0.604',
    amountMax: '0.71272',
    gapMinMs: 240_000,
    gapMaxMs: 480_000,
    promptStart: true,
  });
});

test('the ceiling is every funder at the top of the range plus a Relay fee each', () => {
  const sizing = splitSizing({ fallbackMax: '0.15' });
  // 10 * (0.71272 + 0.0005)
  assert.equal(splitCeilingWei(10, sizing), (7_132_200_000_000_000_000n).toString());
  assert.equal(splitCeilingWei(0, sizing), '0');
});

test('the deal is round-robin and even', () => {
  const groups = dealRoundRobin(['a', 'b', 'c', 'd', 'e', 'f', 'g'], ['S1', 'S2', 'S3']);
  assert.deepEqual(groups, [
    { source: 'S1', targets: ['a', 'd', 'g'] },
    { source: 'S2', targets: ['b', 'e'] },
    { source: 'S3', targets: ['c', 'f'] },
  ]);
});

test('every target is dealt exactly once; a source can be left with none', () => {
  const targets = Array.from({ length: 50 }, (_, i) => `t${i}`);
  const groups = dealRoundRobin(targets, ['a', 'b', 'c', 'd']);
  assert.deepEqual(groups.flatMap((g) => g.targets).sort(), [...targets].sort());
  const sizes = groups.map((g) => g.targets.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
  assert.deepEqual(dealRoundRobin(['x'], ['a', 'b']).map((g) => g.targets), [['x'], []]);
  assert.deepEqual(dealRoundRobin(['x'], []), []);
});

test('split names carry the minute and the index', () => {
  const at = new Date('2026-12-06T14:05:33Z');
  assert.equal(splitName('split', at), 'split 2026-12-06 14:05');
  assert.equal(splitName('divide', at, 2), 'divide 2026-12-06 14:05 #2');
});
