'use strict';

class JobConflictError extends Error {
  constructor(message) { super(message); this.name = 'JobConflictError'; this.status = 409; }
}

function createRunner({ store, now = Date.now }) {
  const running = new Map(); // id -> { stop, accounts:Set }

  function lockedBy(accounts) {
    for (const [id, r] of running) for (const a of accounts) if (r.accounts.has(a)) return id;
    return null;
  }

  function start({ user, job, accounts, run }) {
    const accts = new Set(accounts.map((a) => a.toLowerCase()));
    const holder = lockedBy(accts);
    if (holder) throw new JobConflictError(`Another job (${holder}) is already sending from one of these wallets.`);
    const started = store.update(user, job.id, (j) => { j.status = 'running'; j.error = null; });
    const state = { stop: false, accounts: accts };
    running.set(job.id, state);
    const handle = {
      id: job.id,
      user,
      get: () => store.get(user, job.id),
      update: (mutator) => store.update(user, job.id, mutator),
      shouldStop: () => state.stop,
      log: (message) => store.update(user, job.id, (j) => { j.log.push({ at: now(), message }); }),
    };
    // A failed write here (file gone, disk full, Windows EPERM/EBUSY) must not
    // crash the process or keep the account locked: log it and carry on.
    const finish = (mutator) => {
      try {
        store.update(user, job.id, mutator);
      } catch (err) {
        console.error(`job ${job.id}: could not record status: ${err.message}`);
      }
    };
    (async () => {
      try {
        await run(handle);
        finish((j) => { j.status = state.stop ? 'stopped' : 'done'; });
      } catch (err) {
        finish((j) => { j.status = state.stop ? 'stopped' : 'failed'; j.error = err.message; });
      } finally {
        running.delete(job.id);
      }
    })().catch((err) => {
      console.error(`job ${job.id}: runner error: ${err && err.message}`);
    });
    return started;
  }

  function stop(user, id) {
    const r = running.get(id);
    if (r) r.stop = true;
    return Boolean(r);
  }

  return { start, stop, isRunning: (id) => running.has(id) };
}

module.exports = { createRunner, JobConflictError };
