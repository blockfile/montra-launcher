import test from 'node:test';
import assert from 'node:assert/strict';
import { stepCell, fundKeys, sweepKeys } from './stepCell.js';

test('a dry-run signed step says so', () => {
  assert.equal(stepCell({ status: 'signed', dryRun: true }).label, 'signed (dry run)');
  assert.equal(stepCell({ status: 'signed' }).label, 'signed');
});

test('refused and dropped carry the code or note', () => {
  assert.equal(stepCell({ status: 'refused', code: 'funds' }).label, 'refused: funds');
  assert.equal(stepCell({ status: 'dropped', note: 'replaced' }).label, 'dropped: replaced');
  assert.equal(stepCell({ status: 'refused' }).label, 'refused');
});

test('no step: pending while running and planned, else skipped or a dash', () => {
  assert.equal(stepCell(undefined, { planned: true, running: true }).label, 'pending');
  assert.equal(stepCell(undefined, { planned: true, running: false }).label, 'skipped');
  assert.equal(stepCell(undefined, { planned: false, running: true }).label, '—');
});

test('mined, sent and reverted map to a tone', () => {
  assert.deepEqual(stepCell({ status: 'mined' }), { label: 'mined', tone: 'ok' });
  assert.equal(stepCell({ status: 'reverted' }).tone, 'bad');
  assert.equal(stepCell({ status: 'sent' }).tone, 'wait');
});

test('fundKeys and sweepKeys follow the job step keys', () => {
  assert.deepEqual(fundKeys('w1'), { hype: 'hype:w1', quote: 'quote:w1', approve: 'approveQuote:w1' });
  assert.deepEqual(sweepKeys('w1', '0xT', '0xQ'), { token: 'token:0xT:w1', quote: 'token:0xQ:w1', hype: 'hype:w1' });
});

test('an expired step reads as expired, in the bad tone', () => {
  assert.deepEqual(stepCell({ status: 'expired' }), { label: 'expired', tone: 'bad' });
});
