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
