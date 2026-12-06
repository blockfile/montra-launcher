'use strict';

// Where a user's seasoning campaigns live between restarts: one file per user, holding every
// campaign (they run side by side, one per funder), the key backups on record, and the seeds
// handed off, withdrawn, and the funders flagged super-main.
//
// Written to a temp file and renamed: a campaign is written thousands of times over weeks, and a
// process killed during one write must not leave half a file where the record of which wallets
// were funded used to be.

const fs = require('fs');
const path = require('path');

const DEFAULT_ID = 'default';
const empty = () => ({ version: 1, campaigns: [], backups: [], graduated: [], withdrawn: [], superMains: [] });

function build(file, now) {
  let cache = null;

  function load() {
    if (cache) return cache;
    if (!fs.existsSync(file)) { cache = empty(); return cache; }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      cache = { ...empty(), ...Object.fromEntries(Object.keys(empty()).filter((k) => parsed[k] !== undefined).map((k) => [k, parsed[k]])) };
    } catch {
      // A corrupt file must not stop the server, and must not be silently overwritten either.
      fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
      cache = empty();
    }
    return cache;
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  const campaigns = () => load().campaigns.slice();
  const get = (id) => load().campaigns.find((c) => c.id === id) || null;
  const running = () => load().campaigns.filter((c) => c.status === 'running');

  function create(campaign) {
    const store = load();
    if (store.campaigns.some((c) => c.id === campaign.id)) throw new Error(`campaign ${campaign.id} already exists`);
    store.campaigns.unshift(campaign);
    persist();
    return campaign;
  }

  function update(id, patch) {
    const c = get(id);
    if (!c) throw new Error(`no campaign ${id}`);
    Object.assign(c, patch);
    persist();
    return c;
  }

  function updateTransfer(id, transferId, patch) {
    const c = get(id);
    if (!c) throw new Error(`no campaign ${id}`);
    const t = c.transfers.find((x) => x.id === transferId);
    if (!t) throw new Error(`no transfer ${transferId} in campaign ${id}`);
    Object.assign(t, patch);
    persist();
    return t;
  }

  // Every seed named by any season campaign, in any status, forever: a seed gets one transfer from
  // one place. Splits claim nothing: they pay funders, which may be topped up again.
  function claimedSeedIds() {
    const claimed = new Set();
    for (const c of load().campaigns) {
      if ((c.kind || 'season') !== 'season') continue;
      for (const t of c.transfers) claimed.add(t.walletId);
    }
    return claimed;
  }

  function recordBackup(walletIds) {
    load().backups.push({ at: new Date(now()).toISOString(), walletIds: [...walletIds] });
    persist();
  }

  // Which of these wallets have no backup on record (the gap, so a refusal can name them).
  function notBackedUp(walletIds) {
    const seen = new Set();
    for (const b of load().backups) for (const id of b.walletIds) seen.add(id);
    return walletIds.filter((id) => !seen.has(id));
  }

  function recordGraduated(entries) {
    load().graduated.unshift(...entries.map((e) => ({ ...e })));
    persist();
  }
  const graduated = () => load().graduated.slice();

  // A flagged list of { id, address, at }: add is idempotent, remove by id.
  function flagList(key) {
    return {
      add(entries) {
        const store = load();
        const have = new Set(store[key].map((e) => e.id));
        const fresh = entries.filter((e) => !have.has(e.id)).map((e) => ({ ...e }));
        if (!fresh.length) return;
        store[key].unshift(...fresh);
        persist();
      },
      remove(ids) {
        const store = load();
        const drop = new Set(ids);
        const before = store[key].length;
        store[key] = store[key].filter((e) => !drop.has(e.id));
        if (store[key].length !== before) persist();
      },
      ids: () => new Set(load()[key].map((e) => e.id)),
      all: () => load()[key].slice(),
    };
  }
  // Withdrawn: seeds set aside (their keys are in use elsewhere); never offered for a claim.
  const withdrawnList = flagList('withdrawn');
  // Super-mains: funders that pay the other funders (splits) and receive the funder sweep.
  const superMainList = flagList('superMains');

  // Every id ever recorded as a seed: claimed, withdrawn or handed off. The funder sweep refuses them.
  function everSeedIds() {
    const ids = claimedSeedIds();
    for (const e of load().withdrawn) ids.add(e.id);
    for (const e of load().graduated) ids.add(e.id);
    return ids;
  }

  return {
    campaigns, get, running, create, update, updateTransfer,
    claimedSeedIds, everSeedIds, recordBackup, notBackedUp, recordGraduated, graduated,
    withdraw: withdrawnList.add, restoreWithdrawn: withdrawnList.remove, withdrawnSeedIds: withdrawnList.ids, withdrawn: withdrawnList.all,
    markSuperMain: superMainList.add, unmarkSuperMain: superMainList.remove, superMainIds: superMainList.ids, superMains: superMainList.all,
    flush: persist,
    _reset() { cache = null; },
  };
}

// One memo per data directory, so a context built for a test never sees another's stores.
function createStores({ dataDir, now = Date.now }) {
  if (!dataDir) throw new Error('the season store needs a data directory (config.dataDir)');
  const dir = path.join(dataDir, 'season');
  const instances = new Map();
  // userId is a slug validated at creation (users.slug), never taken from a request body.
  const pathFor = (userId = DEFAULT_ID) => path.join(dir, `${userId}.json`);
  function storeFor(userId = DEFAULT_ID) {
    if (!instances.has(userId)) instances.set(userId, build(pathFor(userId), now));
    return instances.get(userId);
  }
  // Every user with a store file: what the boot resume walks.
  function userIds() {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => /^[A-Za-z0-9_-]+\.json$/.test(n)).map((n) => n.slice(0, -5));
  }
  return { storeFor, pathFor, userIds };
}

module.exports = { createStores };
