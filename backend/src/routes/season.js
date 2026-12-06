'use strict';

// The Season tab: funding wallets drip HYPE into fresh seed wallets through Relay over days
// (season/runner.js), the seeds age, and the Launch and Transfer tabs claim the aged ones.
// These routes only ever touch `funder` and `seed` wallets (season/roles.js).
//
// Seed wallets are never swept: the funder sweep takes funders only (season/sweep.js).

const express = require('express');
const { requireApiKey, requireAuthConfigured } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const { activityFor } = require('../store/activity');
const { balancesOf } = require('../wallets/balances');
const { runSweep } = require('../jobs/sweep');
const { runRelaySweep } = require('../jobs/relaySweep');
const { assertNoPendingSends, assertSendsOpen } = require('../jobs/pending');
const { publicJob, assertSameMode } = require('./jobView');
const { attach } = require('../season');
const { ROLES } = require('../season/roles');
const plan = require('../season/plan');
const rng = require('../season/rng');
const campaigns = require('../season/campaigns');
const seasoned = require('../season/seasoned');
const sweep = require('../season/sweep');

const DAY_MS = 24 * 3_600_000;
const MAX_GENERATE = 5000;
const LIVE = ['running', 'paused', 'halted'];
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const notFound = (message) => Object.assign(new Error(message), { status: 404 });
const asBadRequest = (err) => { if (!err.status) err.status = 400; return err; };
const kindOf = (c) => c.kind || 'season';

// Where a claim goes: the tab's target role, capped by MAX_WALLETS.
const CLAIM_TARGETS = { launch: { role: 'bundle', name: 'bundle', tab: 'Launch' }, transfer: { role: 'dest', name: 'destination', tab: 'Transfer' } };

function idList(body, what = 'ids') {
  const ids = body && body[what];
  if (!Array.isArray(ids) || !ids.length) throw badRequest(`${what} must be a list of wallet ids`);
  return [...new Set(ids.map(String))];
}

// A campaign as the console may see it: the signed bytes never leave the server.
function publicCampaign(c) {
  return {
    ...c,
    transfers: c.transfers.map((t) => {
      if (!t.step) return t;
      const { raw, ...step } = t.step; // eslint-disable-line no-unused-vars
      return { ...t, step };
    }),
  };
}

module.exports = function seasonRoutes(ctx) {
  const r = express.Router();
  const season = attach(ctx);
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const minHours = () => Number(ctx.config.seasonedMinHours ?? 24);
  const open = (req) => ({ ks: keystoreFor(req.user.id), store: season.storeFor(req.user.id), user: req.user.id });
  const record = (user, kind, summary, detail) => activityFor(user).record(kind, summary, detail);
  const funders = (ks) => ks.walletsWithRole(ROLES.funder);
  const seeds = (ks) => ks.walletsWithRole(ROLES.seed);
  const stamp = (wallets) => { const at = new Date(now()).toISOString(); return wallets.map((w) => ({ id: w.id, address: w.address, at })); };

  // ── wallets ────────────────────────────────────────────────────────────────────────────────

  // Funders with their HYPE (null when it could not be read: never shown as 0), seeds with what
  // the store knows of their funding. No seed balance is read: there may be thousands.
  r.get('/season/wallets', async (req, res, next) => {
    try {
      const { ks, store } = open(req);
      const all = store.campaigns();
      const funderList = funders(ks);
      const seedList = seeds(ks);
      let bal = null;
      try { bal = await balancesOf(ctx.read, funderList.map((w) => w.address)); } catch { bal = null; }
      const superMains = store.superMainIds();
      const splitSources = new Set(all.filter((c) => kindOf(c) === 'split').map((c) => c.funderId));
      const inCampaign = new Map(all.filter((c) => LIVE.includes(c.status)).map((c) => [c.funderId, c]));
      const funding = seasoned.fundingBySeed(store);
      const gap = new Set(store.notBackedUp([...funderList, ...seedList].map((w) => w.id)));
      const withdrawn = store.withdrawnSeedIds();
      res.json({
        funders: funderList.map((w) => {
          const c = inCampaign.get(w.id);
          return {
            id: w.id,
            address: w.address,
            label: w.label,
            createdAt: w.createdAt,
            hype: bal ? bal[w.address].hype.toString() : null,
            inCampaign: c ? { id: c.id, name: c.name, status: c.status } : null,
            isSuperMain: superMains.has(w.id),
            isSplitSource: splitSources.has(w.id),
            backedUp: !gap.has(w.id),
          };
        }),
        seeds: seedList.map((w) => {
          const f = funding.get(w.id);
          const fundedAt = seasoned.fundedAtOf(f);
          return {
            id: w.id,
            address: w.address,
            label: w.label,
            createdAt: w.createdAt,
            claimed: Boolean(f),
            backedUp: !gap.has(w.id),
            withdrawn: withdrawn.has(w.id),
            campaignId: f ? f.campaign.id : null,
            campaignName: f ? f.campaign.name : null,
            campaignStatus: f ? f.campaign.status : null,
            transferStatus: f ? f.transfer.status : null,
            amountWei: f ? f.transfer.amountWei : null,
            fundedAt,
            hoursSinceFunded: fundedAt ? Math.floor((now() - Date.parse(fundedAt)) / seasoned.HOUR_MS) : null,
          };
        }),
        planDefaults: plan.DEFAULTS,
        planLimits: plan.LIMITS,
        minHours: minHours(),
        dryRun: Boolean(ctx.config.dryRun),
      });
    } catch (err) { next(err); }
  });

  r.post('/season/wallets/generate', requireApiKey, (req, res, next) => {
    try {
      const { ks, user } = open(req);
      const { count = 1, role, label } = req.body || {};
      if (role !== ROLES.funder && role !== ROLES.seed) throw badRequest('role must be "funder" or "seed"');
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1 || n > MAX_GENERATE) throw badRequest(`count must be a whole number from 1 to ${MAX_GENERATE}`);
      const made = ks.generate(n, { label, role });
      record(user, 'wallets', `generated ${made.length} ${role} wallet(s) on the Season tab`, { count: made.length, role });
      res.json({ wallets: made });
    } catch (err) { next(asBadRequest(err)); }
  });

  // Seeds are generated only: an imported wallet has a history, which a seed must not have.
  r.post('/season/wallets/import', requireApiKey, requireAuthConfigured, (req, res, next) => {
    try {
      const { ks, user } = open(req);
      const { privateKeys, role = ROLES.funder, label } = req.body || {};
      if (role !== ROLES.funder) throw badRequest('only funding wallets can be imported; seed wallets are generated');
      if (!Array.isArray(privateKeys) || !privateKeys.length) throw badRequest('privateKeys must be a list of private keys');
      if (privateKeys.length > 200) throw badRequest('at most 200 keys in one import');
      const added = ks.importKeys(privateKeys.map(String), { label, role });
      record(user, 'wallets', `imported ${added.length} funding wallet(s) on the Season tab`, { count: added.length });
      res.json({ wallets: added });
    } catch (err) { next(asBadRequest(err)); }
  });

  // Delete = archive (keystore.remove). Refused while a live campaign pays from the wallet or
  // still owes it its transfer, or while a deposit for it is with Relay.
  r.delete('/season/wallets/:id', requireApiKey, (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const w = ks.list().find((x) => x.id === req.params.id);
      if (!w || (w.role !== ROLES.funder && w.role !== ROLES.seed)) throw notFound('no such Season tab wallet');
      const all = store.campaigns();
      const live = all.filter((c) => LIVE.includes(c.status));
      const paying = live.find((c) => c.funderId === w.id);
      if (paying) throw conflict(`this wallet pays for campaign "${paying.name}" (${paying.status}); cancel the campaign first`);
      const owing = live.find((c) => c.transfers.some((t) => t.walletId === w.id && (t.status === 'pending' || t.status === 'deposited')));
      if (owing) throw conflict(`campaign "${owing.name}" (${owing.status}) still owes this wallet a transfer; cancel the campaign first`);
      // A deposit with Relay, or signed bytes that may still land: the wallet's story is not over.
      const open$ = (t) => t.status === 'deposited' || (t.status === 'pending' && Boolean(t.step && t.step.raw));
      const watching = all.find((c) => c.transfers.some((t) => open$(t) && (c.funderId === w.id || t.walletId === w.id)));
      if (watching) throw conflict(`a deposit of campaign "${watching.name}" is still with Relay or may still land; wait until it is funded or refunded`);
      const out = ks.remove(w.id);
      record(user, 'wallets', `archived ${w.role} wallet ${out.address}; recoverable from the server until purged`, { address: out.address });
      for (const gone of out.evicted || []) {
        record(user, 'wallets', `evicted wallet ${gone.address} from a full archive; its key is destroyed`, { address: gone.address, deletedAt: gone.deletedAt, reason: 'archive full' });
      }
      res.json(out);
    } catch (err) { next(asBadRequest(err)); }
  });

  // Private keys for an offline backup, and the record that these wallets were backed up (a
  // campaign funds no wallet without one). Shapes: { walletIds } exactly those; { fundersOnly };
  // otherwise the seeds, narrowed by { minAgeDays } (funded at least that long ago), plus the
  // funders with { includeFunders }.
  r.post('/season/wallets/backup', requireApiKey, requireAuthConfigured, (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const body = req.body || {};
      if (body.confirm !== true) throw badRequest('backup requires { confirm: true }');
      const all = ks.exportAll().filter((w) => w.role === ROLES.funder || w.role === ROLES.seed);
      const funding = seasoned.fundingBySeed(store);
      const fundedAt = (w) => (w.role === ROLES.seed ? seasoned.fundedAtOf(funding.get(w.id)) : null);
      let picked;
      let what;
      if (Array.isArray(body.walletIds)) {
        const want = new Set(body.walletIds.map(String));
        picked = all.filter((w) => want.has(w.id));
        what = 'selected';
      } else if (body.fundersOnly) {
        picked = all.filter((w) => w.role === ROLES.funder);
        what = 'funders';
      } else {
        const minAgeDays = body.minAgeDays === undefined || body.minAgeDays === null || body.minAgeDays === '' ? null : Number(body.minAgeDays);
        if (minAgeDays !== null && (!Number.isFinite(minAgeDays) || minAgeDays < 0)) throw badRequest('minAgeDays must be a number of days, 0 or more');
        picked = all.filter((w) => {
          if (w.role === ROLES.funder) return Boolean(body.includeFunders);
          if (minAgeDays === null) return true;
          const at = fundedAt(w);
          return Boolean(at) && now() - Date.parse(at) >= minAgeDays * DAY_MS;
        });
        what = minAgeDays !== null ? `seeds funded ${minAgeDays}+ days ago` : body.includeFunders ? 'all' : 'seeds';
      }
      if (!picked.length) throw badRequest('no wallet matches that export');
      console.warn(`[montra-launcher] SEASON KEY BACKUP EXPORTED (${what}): ${picked.length} private keys`);
      store.recordBackup(picked.map((w) => w.id));
      record(user, 'export', `downloaded a backup of ${picked.length} Season tab private key(s) (${what})`, { count: picked.length, scope: what, walletScope: 'season' });
      res.json({
        exportedAt: new Date(now()).toISOString(),
        chainId: ctx.config.chainId,
        count: picked.length,
        scope: what,
        walletScope: 'season',
        warning: 'These private keys control real funds. Anyone holding this file can spend every wallet in it. Store it offline. There are no mnemonics: the keystore holds private keys only.',
        wallets: picked.map((w) => {
          const at = fundedAt(w);
          return { id: w.id, address: w.address, label: w.label, role: w.role, createdAt: w.createdAt, privateKey: w.privateKey, fundedAt: at, daysSinceFunded: at ? Math.floor((now() - Date.parse(at)) / DAY_MS) : null };
        }),
      });
    } catch (err) { next(asBadRequest(err)); }
  });

  // ── super-mains ────────────────────────────────────────────────────────────────────────────
  r.post('/season/funders/super-main', requireApiKey, (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const ids = idList(req.body);
      const byId = new Map(funders(ks).map((w) => [w.id, w]));
      const strangers = ids.filter((id) => !byId.has(id));
      if (strangers.length) throw badRequest(`${strangers.length} id(s) are not funding wallets`);
      const everSeed = store.everSeedIds();
      if (ids.some((id) => everSeed.has(id))) throw badRequest('a wallet that was ever a seed cannot be a super-main');
      store.markSuperMain(stamp(ids.map((id) => byId.get(id))));
      record(user, 'season', `marked ${ids.length} funding wallet(s) as super-main`, { count: ids.length });
      res.json({ superMains: store.superMains() });
    } catch (err) { next(err); }
  });

  r.post('/season/funders/super-main/clear', requireApiKey, (req, res, next) => {
    try {
      const { store, user } = open(req);
      const ids = idList(req.body);
      store.unmarkSuperMain(ids);
      record(user, 'season', `cleared the super-main mark on ${ids.length} funding wallet(s)`, { count: ids.length });
      res.json({ superMains: store.superMains() });
    } catch (err) { next(err); }
  });

  // ── seasoned hand-off ──────────────────────────────────────────────────────────────────────
  r.get('/season/seasoned', (req, res, next) => {
    try {
      const { ks, store } = open(req);
      const wallets = seasoned.available(ks, store, now(), { minHours: minHours() });
      res.json({ count: wallets.length, minHours: minHours(), wallets, graduated: store.graduated(), withdrawn: store.withdrawn() });
    } catch (err) { next(err); }
  });

  r.post('/season/seasoned/withdraw', requireApiKey, (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const ids = idList(req.body);
      const byId = new Map(seeds(ks).map((w) => [w.id, w]));
      const strangers = ids.filter((id) => !byId.has(id));
      if (strangers.length) throw badRequest(`${strangers.length} id(s) are not seed wallets`);
      store.withdraw(stamp(ids.map((id) => byId.get(id))));
      record(user, 'season', `withdrew ${ids.length} seed wallet(s) from the pool`, { count: ids.length });
      res.json({ withdrawn: store.withdrawn(), count: ids.length });
    } catch (err) { next(err); }
  });

  r.post('/season/seasoned/restore', requireApiKey, (req, res, next) => {
    try {
      const { store, user } = open(req);
      const ids = idList(req.body);
      store.restoreWithdrawn(ids);
      record(user, 'season', `returned ${ids.length} seed wallet(s) to the pool`, { count: ids.length });
      res.json({ withdrawn: store.withdrawn(), count: ids.length });
    } catch (err) { next(err); }
  });

  // Hand the N most aged seeds to the Launch tab (as bundle wallets) or the Transfer tab (as
  // destination wallets). They arrive holding their seasoning HYPE. One-way.
  r.post('/season/seasoned/claim', requireApiKey, (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const { count, to } = req.body || {};
      const target = CLAIM_TARGETS[to];
      if (!target) throw badRequest('to must be "launch" or "transfer"');
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1) throw badRequest('count must be a whole number, 1 or more');
      const have = ks.walletsWithRole(target.role).length;
      const room = Math.max(0, Number(ctx.config.maxWallets) - have);
      if (n > room) throw badRequest(`at most ${ctx.config.maxWallets} ${target.name} wallets per user (MAX_WALLETS). You have ${have}; there is room for ${room}.`);
      const pool = seasoned.available(ks, store, now(), { minHours: minHours() });
      const take = pool.slice(0, n);
      if (!take.length) throw conflict(`no seed wallet is seasoned yet (funded at least ${minHours()} hours ago)`);
      const out = seasoned.claim(ks, store, take.map((w) => w.id), { toRole: target.role, to, now: now(), minHours: minHours() });
      record(user, 'season', `handed ${out.claimed.length} seasoned wallet(s) to the ${target.tab} tab`, { count: out.claimed.length, to });
      res.json({ claimed: out.claimed, available: pool.length - out.claimed.length, shortfall: n - out.claimed.length });
    } catch (err) { next(asBadRequest(err)); }
  });

  // The keys of wallets already handed off: from the live keystore, then from the archive.
  r.post('/season/handoffs/keys', requireApiKey, requireAuthConfigured, (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const body = req.body || {};
      if (body.confirm !== true) throw badRequest('export requires { confirm: true }');
      const ids = idList(body);
      const handedOff = new Map(store.graduated().map((g) => [g.id, g]));
      const strangers = ids.filter((id) => !handedOff.has(id));
      if (strangers.length) throw badRequest(`${strangers.length} id(s) are not in the hand-off record`);
      const liveIds = new Set(ks.list().map((w) => w.id));
      const wallets = [];
      const missing = [];
      for (const id of ids) {
        const g = handedOff.get(id);
        let key = null;
        try { key = liveIds.has(id) ? ks.exportKey(id) : ks.exportArchivedKey(id); } catch { key = null; }
        if (!key || key.address.toLowerCase() !== String(g.address).toLowerCase()) { missing.push({ id, address: g.address }); continue; }
        wallets.push({ id, address: key.address, privateKey: key.privateKey, to: g.to, handedOffAt: g.at, fundedAt: g.fundedAt || null });
      }
      console.warn(`[montra-launcher] SEASON HAND-OFF KEYS EXPORTED: ${wallets.length} private keys`);
      record(user, 'export', `downloaded the private keys of ${wallets.length} handed-off wallet(s)`, { count: wallets.length, walletScope: 'season' });
      res.json({ exportedAt: new Date(now()).toISOString(), chainId: ctx.config.chainId, count: wallets.length, wallets, missing });
    } catch (err) { next(asBadRequest(err)); }
  });

  // ── campaigns ──────────────────────────────────────────────────────────────────────────────
  r.get('/season/campaigns', (req, res, next) => {
    try {
      const { store, user } = open(req);
      res.json({ campaigns: store.campaigns().map((c) => season.runner.status(user, c.id)) });
    } catch (err) { next(err); }
  });

  r.get('/season/campaigns/:id', (req, res, next) => {
    try {
      const { store, user } = open(req);
      const c = store.get(req.params.id);
      if (!c) throw notFound('no such campaign');
      const view = season.runner.status(user, c.id);
      res.json({ campaign: { ...publicCampaign(c), armed: view.armed, inFlight: view.inFlight, nextDueAt: view.nextDueAt } });
    } catch (err) { next(err); }
  });

  // The plan a request describes. Writes nothing. The seed it returns is what start sends back.
  r.post('/season/campaigns/preview', async (req, res, next) => {
    try {
      const { ks, store } = open(req);
      const { transfers, ...rest } = await campaigns.preview(ctx, { ks, store }, req.body || {}, { now: now() });
      res.json({ ...rest, count: transfers.length, firstDueAt: transfers.length ? transfers[0].dueAt : null, lastDueAt: transfers.length ? transfers[transfers.length - 1].dueAt : null });
    } catch (err) { next(err); }
  });

  r.post('/season/campaigns', requireApiKey, async (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      await assertSendsOpen(ctx);
      const campaign = await campaigns.build(ctx, { ks, store }, req.body || {}, { now: now() });
      res.json({ campaign: season.runner.start(user, campaign) });
    } catch (err) { next(err); }
  });

  // One season campaign per funder, `seedsPerFunder` unclaimed seeds each. Each campaign has its
  // own seed, so no two funders follow the same schedule.
  r.post('/season/campaigns/batch', requireApiKey, async (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const body = req.body || {};
      const per = Number(body.seedsPerFunder);
      if (!Number.isInteger(per) || per < 1) throw badRequest('seedsPerFunder must be a whole number, 1 or more');
      const all = funders(ks);
      let chosen;
      if (body.funderIds === undefined || body.funderIds === null) {
        const splitSources = new Set(store.campaigns().filter((c) => kindOf(c) === 'split').map((c) => c.funderId));
        const superMains = store.superMainIds();
        chosen = all.filter((w) => !splitSources.has(w.id) && !superMains.has(w.id) && !sweep.busyReason(store, w.id));
      } else {
        if (!Array.isArray(body.funderIds) || !body.funderIds.length) throw badRequest('funderIds must name at least one funding wallet');
        const byId = new Map(all.map((w) => [w.id, w]));
        const ids = [...new Set(body.funderIds.map(String))];
        const strangers = ids.filter((id) => !byId.has(id));
        if (strangers.length) throw badRequest(`${strangers.length} id(s) are not funding wallets`);
        chosen = ids.map((id) => byId.get(id));
      }
      if (!chosen.length) throw badRequest('no funding wallet is free to start a campaign');
      await assertSendsOpen(ctx);
      const base = String(body.name ?? '').trim() || 'Season';
      const started = [];
      const failed = [];
      for (const [i, funder] of chosen.entries()) {
        // Free: unclaimed, not withdrawn, and with a key backup on record (a seed without one
        // would fail the whole campaign).
        const claimed = store.claimedSeedIds();
        const withdrawn = store.withdrawnSeedIds();
        const candidates = seeds(ks).filter((w) => !claimed.has(w.id) && !withdrawn.has(w.id)).map((w) => w.id);
        const unprotected = new Set(store.notBackedUp(candidates));
        const free = candidates.filter((id) => !unprotected.has(id)).slice(0, per);
        if (free.length < per) {
          failed.push({ funderId: funder.id, address: funder.address, error: `only ${free.length} unclaimed seed wallet(s) with a key backup are left; ${per} are needed` });
          continue;
        }
        try {
          const campaign = await campaigns.build(ctx, { ks, store }, { name: chosen.length > 1 ? `${base} ${i + 1}` : base, seed: rng.newSeed(), funderId: funder.id, kind: 'season', walletIds: free, params: body.params }, { now: now() });
          started.push(season.runner.start(user, campaign));
        } catch (err) {
          failed.push({ funderId: funder.id, address: funder.address, error: err.message });
        }
      }
      const claimed = store.claimedSeedIds();
      res.json({ started, failed, unusedSeeds: seeds(ks).filter((w) => !claimed.has(w.id)).length });
    } catch (err) { next(err); }
  });

  for (const action of ['pause', 'resume', 'cancel']) {
    r.post(`/season/campaigns/:id/${action}`, requireApiKey, (req, res, next) => {
      try { res.json({ campaign: season.runner[action](req.user.id, req.params.id) }); } catch (err) { next(err); }
    });
  }

  // ── funder sweep ───────────────────────────────────────────────────────────────────────────
  const sweepRoute = (name) => {
    if (name === undefined || name === null || name === '') return 'relay';
    if (name !== 'relay' && name !== 'direct') throw badRequest('route must be "relay" or "direct"');
    return name;
  };

  r.get('/season/sweep/preview', async (req, res, next) => {
    try {
      const { ks, store } = open(req);
      const route = sweepRoute(req.query.route);
      const destination = sweep.destinationOf(ks, store, String(req.query.destinationId || ''));
      const sources = sweep.sourcesOf(ks, store).filter((w) => w.id !== destination.id);
      const bal = await balancesOf(ctx.read, sources.map((w) => w.address));
      const minWei = route === 'relay' ? BigInt(ctx.config.relaySweepMinWei ?? 2_000_000_000_000_000n) : 0n;
      const wallets = [];
      const skipped = [];
      for (const w of sources) {
        const hypeWei = bal[w.address].hype;
        const row = { walletId: w.id, address: w.address, label: w.label, hype: hypeWei.toString() };
        const busy = sweep.busyReason(store, w.id);
        if (busy) skipped.push({ ...row, reason: busy });
        else if (hypeWei === 0n) skipped.push({ ...row, reason: 'empty' });
        else if (hypeWei < minWei) skipped.push({ ...row, reason: 'too little to send through Relay' });
        else wallets.push(row);
      }
      res.json({ destination: { walletId: destination.id, address: destination.address, label: destination.label }, route, wallets, skipped });
    } catch (err) { next(err); }
  });

  // The job signs through sweepKeystore: it cannot sign for anything but a sweepable funder,
  // whatever the job record names. A funder that became busy since the plan is left alone.
  const runSweepJob = (user, job, wallets, { ks, store, destination }) => ctx.runner.start({
    user,
    job,
    accounts: wallets.map((w) => w.address),
    run: (h) => (job.data.relay ? runRelaySweep : runSweep)(ctx, h, {
      keystore: sweep.sweepKeystore(ks, store),
      destination: destination.address,
      beforeWallet: async (id) => sweep.busyReason(store, id),
    }),
  });

  r.post('/season/sweep', requireApiKey, async (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const body = req.body || {};
      if (body.confirm !== true) throw badRequest('the sweep requires { confirm: true }');
      const relay = sweepRoute(body.route) === 'relay';
      const destination = sweep.destinationOf(ks, store, String(body.destinationId || ''));
      // The whole request is refused, before any chain read, if it names anything but a funder.
      const wallets = sweep.assertSources(ks, store, body.walletIds, destination.id);
      const busy = wallets.map((w) => [w, sweep.busyReason(store, w.id)]).filter(([, why]) => why);
      if (busy.length) throw conflict(`${busy.length} funding wallet(s) are busy and cannot be swept now: ${busy.slice(0, 3).map(([w, why]) => `${w.address} (${why})`).join('; ')}`);
      const accounts = wallets.map((w) => w.address);
      await assertSendsOpen(ctx);
      await assertNoPendingSends(ctx, user, accounts);
      const job = ctx.jobs.create(user, 'sweep', { scope: 'season', sourceAddress: destination.address, destinationId: destination.id, walletIds: wallets.map((w) => w.id), tokens: [], ...(relay ? { relay: true } : {}), dryRun: Boolean(ctx.config.dryRun) });
      assertSameMode(ctx, job);
      record(user, 'season', `started a funder sweep of ${wallets.length} wallet(s) to super-main ${destination.address}${relay ? ' through Relay' : ', directly'}`, { count: wallets.length, destination: destination.address, route: relay ? 'relay' : 'direct', jobId: job.id });
      res.json({ job: publicJob(runSweepJob(user, job, wallets, { ks, store, destination })) });
    } catch (err) { next(err); }
  });

  r.post('/season/sweep/:id/resume', requireApiKey, async (req, res, next) => {
    try {
      const { ks, store, user } = open(req);
      const job = ctx.jobs.get(user, req.params.id);
      if (!job || job.type !== 'sweep' || !job.data || job.data.scope !== 'season') throw notFound('no such job');
      assertSameMode(ctx, job);
      await assertSendsOpen(ctx);
      const destination = sweep.destinationOf(ks, store, String(job.data.destinationId || ''));
      if (destination.address.toLowerCase() !== String(job.data.sourceAddress).toLowerCase()) throw conflict('this job was created for another destination; it cannot be resumed');
      // A saved job is trusted no further than the keystore and the store are today.
      let wallets;
      try { wallets = sweep.assertSources(ks, store, job.data.walletIds, destination.id); } catch (err) { throw conflict(`this job cannot be resumed: ${err.message}`); }
      res.json({ job: publicJob(runSweepJob(user, job, wallets, { ks, store, destination })) });
    } catch (err) { next(err); }
  });

  return r;
};
