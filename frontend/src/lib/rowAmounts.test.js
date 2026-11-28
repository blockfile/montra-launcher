import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toBaseUnits } from './rowAmounts.js';

test('decimals become base-unit strings, blanks are zero', () => {
  assert.deepEqual(toBaseUnits(['1.5', '', undefined, '0'], 18), ['1500000000000000000', '0', '0', '0']);
});
test('quote decimals are honoured', () => {
  assert.deepEqual(toBaseUnits(['2'], 6), ['2000000']);
});
test('garbage and negatives never throw, they count as skipped', () => {
  for (const bad of ['abc', '1.', '-1', '1.0000000000000000001', '1e5']) {
    const [out] = toBaseUnits([bad], 18);
    assert.ok(out === '0' || BigInt(out) >= 0n);
  }
  assert.deepEqual(toBaseUnits(['abc'], 18), ['0']);
});
test('a non-array is an empty list', () => {
  assert.deepEqual(toBaseUnits(null), []);
});

import { sentAmounts } from './rowAmounts.js';

const W = [{ id: 'a', hype: '1000000000000000000', quote: '2000000' }, { id: 'b', hype: null, quote: '0' }, { id: 'c', hype: '5000000000000000000' }];
const E = { a: { hype: '3', quote: '5' }, b: { hype: '2', quote: 'zzz' }, c: { hype: '4' } };

test('exact sends the typed amount', () => {
  assert.deepEqual(sentAmounts({ mode: 'exact', wallets: W, entries: E }), ['3000000000000000000', '2000000000000000000', '4000000000000000000']);
});
test('topup sends the difference; above target sends 0; unread held counts as 0', () => {
  assert.deepEqual(sentAmounts({ mode: 'topup', wallets: W, entries: E }), ['2000000000000000000', '2000000000000000000', '0']);
});
test('quote field uses its decimals; unparseable is 0', () => {
  assert.deepEqual(sentAmounts({ mode: 'exact', wallets: W, entries: E, decimals: 6, field: 'quote' }), ['5000000', '0', '0']);
  assert.deepEqual(sentAmounts({ mode: 'topup', wallets: W, entries: E, decimals: 6, field: 'quote' }), ['3000000', '0', '0']);
});
