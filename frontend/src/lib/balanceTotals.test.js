import test from 'node:test';
import assert from 'node:assert/strict';
import { sumBalances } from './balanceTotals.js';

test('sums base units exactly, beyond double precision', () => {
  const rows = [{ hype: '9007199254740993' }, { hype: '1' }, { hype: '1000000000000000000000' }];
  assert.equal(sumBalances(rows, 'hype').total, 1000009007199254740994n);
});

test('an unread balance adds nothing and is counted', () => {
  const rows = [{ quote: '5' }, { quote: '' }, {}, { quote: null }];
  assert.deepEqual(sumBalances(rows, 'quote'), { total: 5n, unread: 3 });
});

test('no rows is zero', () => {
  assert.deepEqual(sumBalances([], 'hype'), { total: 0n, unread: 0 });
});
