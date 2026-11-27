import test from 'node:test';
import assert from 'node:assert/strict';
import units from '../../../shared/units.js';
import { splitEvenly, fundRows, fundTotals } from './fundPlan.js';

const { parseUnits } = units;

test('splitEvenly adds up exactly', () => {
  const parts = splitEvenly('1', 3, 18);
  assert.equal(parts.length, 3);
  // The brief's float check (round to 1e-6) cannot hold for 1/3 split three ways
  // (0.333333 x 3 = 0.999999), so the sum is checked exactly, in base units.
  const sum = parts.reduce((a, p) => a + parseUnits(p, 18), 0n);
  assert.equal(sum, 10n ** 18n);
  assert.deepEqual(splitEvenly('0.3', 3, 18), ['0.1', '0.1', '0.1']);
});

test('splitEvenly puts the remainder on the last wallet, in base units', () => {
  // 1 / 3 at 6 decimals: 333333, 333333, 333334
  assert.deepEqual(splitEvenly('1', 3, 6), ['0.333333', '0.333333', '0.333334']);
  // 18 decimals: exact, no float rounding
  const parts = splitEvenly('1', 3, 18);
  assert.deepEqual(parts, ['0.333333333333333333', '0.333333333333333333', '0.333333333333333334']);
});

test('splitEvenly edge cases', () => {
  assert.deepEqual(splitEvenly('1', 0, 18), []);
  assert.deepEqual(splitEvenly('', 2, 18), ['0', '0']);
});

test('fundRows drops empty rows', () => {
  const rows = fundRows([{ id: 'a' }, { id: 'b' }], { a: { hype: '0.1', quote: '' }, b: { hype: '', quote: '0' } });
  assert.deepEqual(rows, [{ walletId: 'a', hype: '0.1', quote: '' }]);
});

test('fundRows keeps a quote-only row and ignores wallets with no entry', () => {
  const rows = fundRows([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { b: { hype: '0', quote: '2' } });
  assert.deepEqual(rows, [{ walletId: 'b', hype: '0', quote: '2' }]);
});

test('fundTotals in base units', () => {
  assert.deepEqual(fundTotals([{ hype: '0.1', quote: '2' }, { hype: '0.2', quote: '' }], 6), { hype: 3n * 10n ** 17n, quote: 2_000_000n });
});

test('fundRows with erc20 false drops a row that only has a quote amount', () => {
  const entries = { a: { hype: '', quote: '5' }, b: { hype: '0.1', quote: '5' } };
  assert.deepEqual(fundRows([{ id: 'a' }, { id: 'b' }], entries, { erc20: false }), [{ walletId: 'b', hype: '0.1', quote: '' }]);
});

test('fundRows with erc20 true keeps a quote-only row', () => {
  const entries = { a: { hype: '', quote: '5' } };
  assert.deepEqual(fundRows([{ id: 'a' }], entries, { erc20: true }), [{ walletId: 'a', hype: '', quote: '5' }]);
});
