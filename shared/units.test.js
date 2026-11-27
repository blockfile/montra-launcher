'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUnits, formatUnits, isAddress } = require('./units');

test('parseUnits', () => {
  assert.equal(parseUnits('1', 18), 10n ** 18n);
  assert.equal(parseUnits('0.05', 18), 5n * 10n ** 16n);
  assert.equal(parseUnits('12.5', 6), 12_500_000n);
  assert.throws(() => parseUnits('1.0000001', 6), /decimals/);
  assert.throws(() => parseUnits('-1', 18), /number/);
  assert.throws(() => parseUnits('abc', 18), /number/);
});

test('formatUnits trims and caps the fraction', () => {
  assert.equal(formatUnits(10n ** 18n, 18), '1');
  assert.equal(formatUnits(1234567890000000000n, 18, 4), '1.2345');
  assert.equal(formatUnits(0n, 18), '0');
  assert.equal(formatUnits(5n, 18, 6), '0');
});

test('isAddress', () => {
  assert.equal(isAddress('0x1111111111111111111111111111111111111111'), true);
  assert.equal(isAddress('0x111'), false);
});
