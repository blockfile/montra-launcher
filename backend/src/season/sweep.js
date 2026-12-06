'use strict';

// The funder sweep: what is left in the funding wallets goes to one super-main. The plan here is
// pure over the keystore and the store; routes/season.js reads balances and runs the job
// (jobs/sweep.js or jobs/relaySweep.js).
//
// SEEDS ARE NEVER A SOURCE. A source must hold the funder role today and must never have been
// recorded as a seed (claimed by a campaign, withdrawn, or handed off). That is checked when the
// sweep is planned, and again by the keystore view the job signs through (sweepKeystore), so no
// request and no saved job can make this code sign for a seed.

const { ROLES } = require('./roles');

const LIVE = new Set(['running', 'paused', 'halted']);
const owed = (t) => t.status === 'pending' || t.status === 'deposited';

// Why a funder must be left alone right now, or null. A campaign that is running, paused or halted
// still pays from its funder, and a split in those states still owes its targets.
function busyReason(store, funderId) {
  for (const c of store.campaigns()) {
    if (!LIVE.has(c.status)) continue;
    const name = c.name || c.id;
    if (c.funderId === funderId) return `it pays for campaign "${name}" (${c.status})`;
    if ((c.kind || 'season') === 'split' && (c.transfers || []).some((t) => t.walletId === funderId && owed(t))) {
      return `split "${name}" (${c.status}) still owes it a transfer`;
    }
  }
  return null;
}

// Funders that may be swept: not a super-main, never recorded as a seed.
function sourcesOf(ks, store) {
  const superMains = store.superMainIds();
  const everSeed = store.everSeedIds();
  return ks.walletsWithRole(ROLES.funder).filter((w) => !superMains.has(w.id) && !everSeed.has(w.id));
}

function destinationOf(ks, store, destinationId) {
  const w = ks.walletsWithRole(ROLES.funder).find((x) => x.id === destinationId);
  if (!w || !store.superMainIds().has(w.id)) throw Object.assign(new Error('the destination must be one of your super-main funding wallets'), { status: 400 });
  return w;
}

// Refuse the whole request if any id is not a sweepable funder. Returns the wallets, in request order.
function assertSources(ks, store, walletIds, destinationId) {
  if (!Array.isArray(walletIds) || !walletIds.length) throw Object.assign(new Error('walletIds must name at least one funding wallet'), { status: 400 });
  const ok = new Map(sourcesOf(ks, store).map((w) => [w.id, w]));
  const ids = [...new Set(walletIds.map(String))];
  const bad = ids.filter((id) => !ok.has(id) || id === destinationId);
  if (bad.length) {
    throw Object.assign(new Error(`${bad.length} wallet(s) cannot be swept: ${bad.slice(0, 5).join(', ')}. Only funding wallets that are not super-mains are swept; seed wallets never are.`), { status: 400 });
  }
  return ids.map((id) => ok.get(id));
}

// The only keystore a sweep job sees: it signs for a sweepable funder and for nothing else.
function sweepKeystore(ks, store) {
  return {
    signer(id) {
      if (!sourcesOf(ks, store).some((w) => w.id === id)) throw new Error(`wallet ${id} is not a sweepable funding wallet; the funder sweep does not sign for it`);
      return ks.signer(id);
    },
  };
}

module.exports = { busyReason, sourcesOf, destinationOf, assertSources, sweepKeystore };
