import test from 'node:test';
import assert from 'node:assert/strict';
import { sumBalances, describeTotal } from './balanceTotals.js';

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

test('a fully read total is the plain figure, with no mark and no note', () => {
  assert.deepEqual(describeTotal({ total: 1250000000000000000n, unread: 0 }, 18), {
    figure: '1.25',
    note: '',
    partial: false,
  });
});

test('a total missing balances is a floor, and says how many are missing', () => {
  assert.deepEqual(describeTotal({ total: 1250000000000000000n, unread: 1 }, 18), {
    figure: '≥ 1.25',
    note: '(1 unread)',
    partial: true,
  });
  assert.equal(describeTotal({ total: 0n, unread: 3 }, 18).note, '(3 unread)');
});

test('the figure is formatted at the quote decimals', () => {
  assert.equal(describeTotal({ total: 150000000n, unread: 0 }, 8).figure, '1.5');
});
