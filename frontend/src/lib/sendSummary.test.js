import test from 'node:test';
import assert from 'node:assert/strict';
import { sendSummary } from './sendSummary.js';

test('a blank amount is skipped', () => {
  const s = sendSummary({ sourceHype: '100', amounts: ['10', '', '20'] });
  assert.equal(s.recipients, 2);
  assert.equal(s.of, 3);
  assert.equal(s.totalWei, 30n);
});

test('a total above the source is short by the difference; equal is 0n', () => {
  assert.equal(sendSummary({ sourceHype: '25', amounts: ['10', '20'] }).short, 5n);
  assert.equal(sendSummary({ sourceHype: '30', amounts: ['10', '20'] }).short, 0n);
});

test('an unread source is unread, with nothing to compare', () => {
  const s = sendSummary({ sourceHype: null, amounts: ['10'] });
  assert.equal(s.unread, true);
  assert.equal(s.short, null);
  assert.equal(s.sourceWei, null);
});

test('garbage and negative amounts count as skipped', () => {
  const s = sendSummary({ sourceHype: '100', amounts: ['abc', '-5', '0', '7'] });
  assert.equal(s.recipients, 1);
  assert.equal(s.totalWei, 7n);
});

test('an empty list sends nothing', () => {
  const s = sendSummary({ sourceHype: '1', amounts: [] });
  assert.equal(s.recipients, 0);
  assert.equal(s.totalWei, 0n);
});

test('values above 2^53 sum exactly', () => {
  const big = '9007199254740993';
  const s = sendSummary({ sourceHype: '0', amounts: [big, big] });
  assert.equal(s.totalWei, 18014398509481986n);
});

test('a wallet sent only the quote is a recipient too, so "N of M" agrees with "Sending N wallets"', () => {
  const s = sendSummary({ sourceHype: '100', amounts: ['10', '0', '', '0'], quoteAmounts: ['0', '5', '', '-1'] });
  assert.equal(s.recipients, 2);
  assert.equal(s.of, 4);
  assert.equal(s.totalWei, 10n, 'the HYPE total is still HYPE only');
  // Both on one row counts once.
  assert.equal(sendSummary({ sourceHype: '1', amounts: ['3'], quoteAmounts: ['4'] }).recipients, 1);
  // Without quote amounts, HYPE alone decides, as before.
  assert.equal(sendSummary({ sourceHype: '1', amounts: ['0', '2'] }).recipients, 1);
});
