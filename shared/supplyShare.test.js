'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pctOfSupply, capFirstBuyTokens } = require('./supplyShare');

test('percent of supply to two decimals', () => {
  assert.equal(pctOfSupply(22_884_051n * 10n ** 18n, 10n ** 27n), 2.29);
  assert.equal(pctOfSupply(0n, 10n ** 27n), 0);
});

test('first-buy cap in tokens', () => {
  assert.equal(capFirstBuyTokens(10n ** 27n, 10), 10n ** 26n);
});
