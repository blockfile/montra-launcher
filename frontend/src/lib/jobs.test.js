import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeJob, isFinal } from './jobs.js';

test('counts steps by status', () => {
  const s = summarizeJob({ status: 'running', data: { dryRun: false }, steps: { a: { status: 'mined' }, b: { status: 'sent' }, c: { status: 'mined' }, d: {} } });
  assert.deepEqual(s, { total: 4, mined: 2, signed: 0, sent: 1, failed: 0, skipped: 1, status: 'running', dryRun: false });
});

test('final states', () => {
  for (const st of ['done', 'failed', 'stopped']) assert.equal(isFinal(st), true);
  for (const st of ['running', 'planned', 'needs-reconcile']) assert.equal(isFinal(st), false);
});

test('a job with no steps or data still summarises', () => {
  assert.deepEqual(summarizeJob({ status: 'planned' }), { total: 0, mined: 0, signed: 0, sent: 0, failed: 0, skipped: 0, status: 'planned', dryRun: false });
});
