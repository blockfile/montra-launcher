'use strict';

// The hand-off: which seeds are seasoned, and moving them into another tab. Pure over the keystore,
// the store and `now`; no chain read.

const { ROLES } = require('./roles');

const HOUR_MS = 3_600_000;

// When each seed was funded: the moment Relay reported the fill of its one transfer. A deposit
// that is only mined, a simulated (dry-run) transfer and an abandoned one are not funded.
function fundingBySeed(store) {
  const byWallet = new Map();
  for (const c of store.campaigns()) {
    if ((c.kind || 'season') !== 'season') continue;
    for (const t of c.transfers || []) byWallet.set(t.walletId, { campaign: c, transfer: t });
  }
  return byWallet;
}

function fundedAtOf(entry) {
  return entry && entry.transfer.status === 'funded' && entry.transfer.fundedAt ? entry.transfer.fundedAt : null;
}

// Seeds another tab may claim: funded, aged at least minHours, not withdrawn. Most aged first.
function available(ks, store, now, { minHours }) {
  const funding = fundingBySeed(store);
  const withdrawn = store.withdrawnSeedIds();
  return ks.walletsWithRole(ROLES.seed)
    .map((w) => {
      const at = fundedAtOf(funding.get(w.id));
      if (!at || withdrawn.has(w.id)) return null;
      const hoursSinceFunded = Math.floor((now - Date.parse(at)) / HOUR_MS);
      return hoursSinceFunded >= minHours ? { id: w.id, address: w.address, label: w.label, fundedAt: at, hoursSinceFunded } : null;
    })
    .filter(Boolean)
    .sort((a, b) => Date.parse(a.fundedAt) - Date.parse(b.fundedAt));
}

// Move seasoned seeds into another tab's role and record them as handed off. All or nothing: every
// id is checked against available() before the first role changes. Not reversible.
function claim(ks, store, ids, { toRole, to, now, minHours }) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('ids[] is required');
  const byId = new Map(available(ks, store, now, { minHours }).map((w) => [w.id, w]));
  const picked = [...new Set(ids)].map((id) => {
    const w = byId.get(id);
    if (!w) throw new Error(`wallet ${id} is not a claimable seasoned wallet`);
    return w;
  });
  const at = new Date(now).toISOString();
  for (const w of picked) ks.setRole(w.id, toRole);
  store.recordGraduated(picked.map((w) => ({ id: w.id, address: w.address, to, at, fundedAt: w.fundedAt })));
  return { claimed: picked.map((w) => ({ id: w.id, address: w.address, label: w.label, fundedAt: w.fundedAt })), at };
}

module.exports = { available, claim, fundingBySeed, fundedAtOf, HOUR_MS };
