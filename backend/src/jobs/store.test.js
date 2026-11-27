'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createJobStore } = require('./store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-'));

test('create, get, update persist to disk', () => {
  const dir = tmp();
  let n = 0;
  const s = createJobStore({ dir, now: () => 1000 + n, newId: () => `j${++n}` });
  const j = s.create('alice', 'fund', { targets: [1] });
  assert.equal(j.status, 'created');
  s.update('alice', j.id, (job) => { job.status = 'running'; job.steps.a = { status: 'sent' }; });
  const again = createJobStore({ dir }).get('alice', j.id);
  assert.equal(again.status, 'running');
  assert.equal(again.steps.a.status, 'sent');
  assert.ok(fs.existsSync(path.join(dir, 'alice', `${j.id}.json`)));
});

test('users cannot read each other\'s jobs', () => {
  const s = createJobStore({ dir: tmp() });
  const j = s.create('alice', 'fund', {});
  assert.equal(s.get('bob', j.id), null);
});

test('list is newest first and filters by type', () => {
  let t = 0;
  const s = createJobStore({ dir: tmp(), now: () => ++t });
  s.create('u', 'fund', {}); s.create('u', 'sweep', {}); s.create('u', 'fund', {});
  const funds = s.list('u', { type: 'fund' });
  assert.equal(funds.length, 2);
  assert.ok(funds[0].createdAt > funds[1].createdAt);
});

test('markInterrupted turns running jobs into needs-reconcile', () => {
  const s = createJobStore({ dir: tmp() });
  const j = s.create('u', 'launch', {});
  s.update('u', j.id, (job) => { job.status = 'running'; });
  const hit = s.markInterrupted();
  assert.equal(hit.length, 1);
  assert.equal(s.get('u', j.id).status, 'needs-reconcile');
});

test('ids and users cannot escape the directory', () => {
  const s = createJobStore({ dir: tmp() });
  assert.throws(() => s.get('../x', 'a'), /invalid/);
  assert.throws(() => s.get('u', '../../etc'), /invalid/);
});
