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

// A store whose update() starts throwing once `armed` is set (disk full, file gone, EPERM).
function flakyStore() {
  const { store } = setup();
  const flaky = { armed: false };
  const wrapped = {
    ...store,
    update: (user, id, mutator) => {
      if (flaky.armed) throw new Error('disk gone');
      return store.update(user, id, mutator);
    },
  };
  return { store, wrapped, flaky };
}

async function withQuietLog(fn) {
  const orig = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try { return await fn(logged); } finally { console.error = orig; }
}

async function withUnhandled(fn) {
  const seen = [];
  const onUnhandled = (reason) => seen.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try { await fn(); await new Promise((r) => setTimeout(r, 20)); } finally { process.off('unhandledRejection', onUnhandled); }
  return seen;
}

test('a run that throws while the failure write also throws: no unhandled rejection, lock released', async () => {
  const { store, wrapped, flaky } = flakyStore();
  const runner = createRunner({ store: wrapped });
  const job = store.create('u', 'fund', {});
  const other = store.create('u', 'sweep', {});
  const seen = await withUnhandled(() => withQuietLog(async () => {
    runner.start({ user: 'u', job, accounts: ['0xA'], run: async () => { flaky.armed = true; throw new Error('boom'); } });
    await until(() => !runner.isRunning(job.id));
  }));
  assert.deepEqual(seen, []);
  flaky.armed = false;
  runner.start({ user: 'u', job: other, accounts: ['0xa'], run: async () => {} });
  await until(() => store.get('u', other.id).status === 'done');
});

test('a successful run whose final write throws: no unhandled rejection, lock released', async () => {
  const { store, wrapped, flaky } = flakyStore();
  const runner = createRunner({ store: wrapped });
  const job = store.create('u', 'fund', {});
  const other = store.create('u', 'sweep', {});
  const seen = await withUnhandled(() => withQuietLog(async () => {
    runner.start({ user: 'u', job, accounts: ['0xA'], run: async () => { flaky.armed = true; } });
    await until(() => !runner.isRunning(job.id));
  }));
  assert.deepEqual(seen, []);
  flaky.armed = false;
  runner.start({ user: 'u', job: other, accounts: ['0xa'], run: async () => {} });
  await until(() => store.get('u', other.id).status === 'done');
});
