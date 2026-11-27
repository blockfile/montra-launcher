'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SAFE = /^[A-Za-z0-9_-]{1,64}$/;
const ACTIVE = new Set(['running']);

function createJobStore({ dir, now = Date.now, newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16) }) {
  function fileFor(user, id) {
    if (!SAFE.test(user) || !SAFE.test(id)) throw new Error('invalid job user or id');
    return path.join(dir, user, `${id}.json`);
  }
  function write(job) {
    const file = fileFor(job.user, job.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(job, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return job;
  }
  function get(user, id) {
    const file = fileFor(user, id);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  function create(user, type, data) {
    const t = now();
    return write({ id: newId(), user, type, status: 'created', createdAt: t, updatedAt: t, data, steps: {}, log: [], error: null });
  }
  function update(user, id, mutator) {
    const job = get(user, id);
    if (!job) throw new Error(`no job ${id}`);
    mutator(job);
    job.updatedAt = now();
    return write(job);
  }
  function list(user, { type, limit = 50 } = {}) {
    const d = path.join(dir, user);
    if (!SAFE.test(user) || !fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')))
      .filter((j) => !type || j.type === type)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }
  function markInterrupted() {
    if (!fs.existsSync(dir)) return [];
    const hit = [];
    for (const user of fs.readdirSync(dir)) {
      if (!SAFE.test(user)) continue;
      for (const j of list(user, { limit: Infinity })) {
        if (ACTIVE.has(j.status)) hit.push(update(user, j.id, (job) => { job.status = 'needs-reconcile'; job.log.push({ at: now(), message: 'The server restarted while this job ran; check it and press Resume.' }); }));
      }
    }
    return hit;
  }
  return { create, get, update, list, markInterrupted };
}

module.exports = { createJobStore };
