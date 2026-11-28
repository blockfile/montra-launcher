import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeJob, isFinal, isGone } from './jobs.js';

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

// A job the server does not have (a fresh data/ folder, another server) answers 404 on
// every poll. That is final for the saved id; anything else is a blip worth retrying.
test('isGone: only a 404 means the saved job no longer exists', () => {
  assert.equal(isGone(Object.assign(new Error('no such job'), { status: 404 })), true);
  assert.equal(isGone(Object.assign(new Error('boom'), { status: 500 })), false);
  assert.equal(isGone(Object.assign(new Error('mode'), { status: 409 })), false);
  assert.equal(isGone(new Error('Failed to fetch')), false); // no response at all
  assert.equal(isGone(null), false);
  assert.equal(isGone(undefined), false);
});
