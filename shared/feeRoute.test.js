'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { routeFor, validateFeeRoute, locksFee, HOLDERS, DEAD, ZERO } = require('./feeRoute');

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';

test('the four shapes', () => {
  assert.deepEqual(routeFor({ kind: 'dev' }), { recipients: [], shares: [] });
  assert.deepEqual(routeFor({ kind: 'address', address: A }), { recipients: [A], shares: [10000] });
  assert.deepEqual(routeFor({ kind: 'holders' }), { recipients: [HOLDERS], shares: [10000] });
  assert.deepEqual(routeFor({ kind: 'split', slots: [{ address: 'HOLDERS', share: 8000 }, { address: A, share: 2000 }] }), { recipients: [HOLDERS, A], shares: [8000, 2000] });
});

test('valid routes pass', () => {
  for (const r of [routeFor({ kind: 'dev' }), routeFor({ kind: 'address', address: A }), routeFor({ kind: 'holders' }), { recipients: [HOLDERS, A, B], shares: [5000, 3000, 2000] }]) {
    assert.deepEqual(validateFeeRoute(r), []);
  }
});

test('money-losing and malformed routes are refused', () => {
  assert.match(validateFeeRoute({ recipients: [ZERO], shares: [10000] }).join(), /zero address/);
  assert.match(validateFeeRoute({ recipients: [DEAD], shares: [10000] }).join(), /dead/i);
  assert.match(validateFeeRoute({ recipients: [A, A], shares: [5000, 5000] }).join(), /twice/);
  assert.match(validateFeeRoute({ recipients: [A, B], shares: [5000, 4000] }).join(), /10,000/);
  assert.match(validateFeeRoute({ recipients: [A, B], shares: [10000, 0] }).join(), /above 0/);
  assert.match(validateFeeRoute({ recipients: [A, B, HOLDERS, '0x3333333333333333333333333333333333333333', '0x4444444444444444444444444444444444444444'], shares: [2000, 2000, 2000, 2000, 2000] }).join(), /at most 4/);
  assert.match(validateFeeRoute({ recipients: ['0x12'], shares: [10000] }).join(), /not an address/);
  assert.match(validateFeeRoute({ recipients: [A], shares: [5000] }).join(), /10,000/);
});

test('holders and splits lock the fee', () => {
  assert.equal(locksFee(routeFor({ kind: 'dev' })), false);
  assert.equal(locksFee(routeFor({ kind: 'address', address: A })), false);
  assert.equal(locksFee(routeFor({ kind: 'holders' })), true);
  assert.equal(locksFee({ recipients: [A, B], shares: [5000, 5000] }), true);
});
