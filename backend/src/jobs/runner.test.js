'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createJobStore } = require('./store');
const { createRunner, JobConflictError } = require('./runner');

const setup = () => { const store = createJobStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'run-')) }); return { store, runner: createRunner({ store }) }; };
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => setImmediate(r)); } throw new Error('timed out'); };

test('a job runs to done', async () => {
  const { store, runner } = setup();
  const job = store.create('u', 'fund', {});
  runner.start({ user: 'u', job, accounts: ['0xA'], run: async (h) => { h.update((j) => { j.steps.x = { status: 'mined' }; }); } });
  await until(() => store.get('u', job.id).status === 'done');
  assert.equal(store.get('u', job.id).steps.x.status, 'mined');
});

test('a throw marks failed with the message', async () => {
  const { store, runner } = setup();
  const job = store.create('u', 'fund', {});
  runner.start({ user: 'u', job, accounts: ['0xA'], run: async () => { throw new Error('boom'); } });
  await until(() => store.get('u', job.id).status === 'failed');
  assert.equal(store.get('u', job.id).error, 'boom');
});

test('stop is cooperative: shouldStop turns true and the job ends stopped', async () => {
  const { store, runner } = setup();
  const job = store.create('u', 'fund', {});
  let release;
  runner.start({ user: 'u', job, accounts: ['0xA'], run: async (h) => { await new Promise((r) => { release = r; }); if (h.shouldStop()) return; } });
  await until(() => release);
  runner.stop('u', job.id);
  release();
  await until(() => store.get('u', job.id).status === 'stopped');
});

test('two jobs sharing a signing account cannot run at once', async () => {
  const { store, runner } = setup();
  const a = store.create('u', 'fund', {});
  const b = store.create('u', 'sweep', {});
  let release;
  runner.start({ user: 'u', job: a, accounts: ['0xAbC'], run: () => new Promise((r) => { release = r; }) });
  assert.throws(() => runner.start({ user: 'u', job: b, accounts: ['0xabc'], run: async () => {} }), JobConflictError);
  await until(() => release); release();
  await until(() => !runner.isRunning(a.id));
  runner.start({ user: 'u', job: b, accounts: ['0xabc'], run: async () => {} });
});
