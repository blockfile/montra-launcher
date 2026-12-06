'use strict';
const express = require('express');
const { getAddress } = require('ethers');
const { requireApiKey } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const { parseUnits } = require('../../../shared/units');
const { HYPE, ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { runFund } = require('../jobs/fund');
const { runSweep } = require('../jobs/sweep');
const { runRelayFund, assertNoUnfinishedRelay } = require('../jobs/relayFund');
const { runRelaySweep } = require('../jobs/relaySweep');
const { assertNoPendingSends, assertSendsOpen } = require('../jobs/pending');
const { publicJob, assertSameMode } = require('./jobView');
const { scopeOf, routeOf, sourceWallet, targetWallets } = require('../wallets/scopes');

const DAY_MS = 24 * 60 * 60 * 1000;
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const conflict = (message) => Object.assign(new Error(message), { status: 409 });
// The server-side command that puts a deleted wallet back (backend/scripts/archive.js). A restore
// keeps the wallet's id, so the job that names it can then be resumed.
const restoreCommand = (user, walletId) => `npm run archive:restore -- ${walletId}${user && user !== 'default' ? ` --user ${user}` : ''}`;
// The scope a saved job records decides its resume, never the request's; a record saved before
// scopes has none and is launch. One naming a scope this server does not know is the record's
// fault, not the request's, so it is a 409, not scopeOf's 400.
function jobScope(job) {
  try {
    return scopeOf(job.data && job.data.scope);
  } catch {
    throw conflict(`this job records an unknown scope (${JSON.stringify(job.data.scope)}); it cannot be resumed`);
  }
}
// A saved job is trusted no further than the keystore: every wallet it names must still be one of
// the scope's targets (and a fund target's recorded address must be that wallet's). Otherwise refuse.
// A wallet gone from the keystore was deleted, and a pending send from that job blocks every new
// one (jobs/pending.js), so the refusal names the way out: restore it, then Resume.
function assertJobTargets(ks, scope, entries, user) {
  const owned = new Map(targetWallets(ks, scope).map((w) => [w.id, w]));
  for (const { walletId, address } of entries) {
    const w = owned.get(walletId);
    if (!w) {
      const other = ks.list().find((x) => x.id === walletId);
      if (other) throw conflict(`this job names a wallet (${walletId}) that is a ${other.role} wallet, not one of your ${targetName(scope)} wallets; it cannot be resumed`);
      throw conflict(`this job names a wallet (${walletId}) that is no longer in your keystore, so it cannot be resumed. Restore it with \`${restoreCommand(user, walletId)}\` (it comes back with the same id), then Resume.`);
    }
    if (address !== undefined && String(address).toLowerCase() !== w.address.toLowerCase()) {
      throw conflict(`this job names a wallet (${walletId}) whose recorded address differs from the keystore's; it cannot be resumed`);
    }
  }
}
// What the scope's target wallets are called to the user.
const targetName = (scope) => (scope.targets === 'bundle' ? 'bundle' : 'destination');
// A job pays from (fund) or sweeps into (sweep) the source it was created for, never a wallet that
// replaced it since: the operator confirmed that address, not the role. A job saved before
// sourceAddress was recorded has none, and resumes from the current source as it always did.
function assertJobSource(job, src) {
  const was = job.data && job.data.sourceAddress;
  if (was === undefined || was === null) return;
  if (String(was).toLowerCase() !== src.address.toLowerCase()) {
    throw conflict(`this job was created for source ${was}; the current source is ${src.address}; it cannot be resumed`);
  }
}

async function quoteDecimals(ctx, quote) {
  if (getAddress(quote) === HYPE) return 18;
  const [d] = await callView(ctx.read, { to: quote, iface: ERC20, fn: 'decimals' });
  return Number(d);
}

module.exports = function transferRoutes(ctx) {
  const r = express.Router();
  const jobFor = (req, type) => {
    const job = ctx.jobs.get(req.user.id, req.params.id);
    if (!job || job.type !== type) throw Object.assign(new Error('no such job'), { status: 404 });
    return job;
  };
  const start = (req, job, accounts, run) => ctx.runner.start({ user: req.user.id, job, accounts, run });

  r.post('/transfer/fund', requireApiKey, async (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const scope = scopeOf(req.body && req.body.scope);
      const { quote = HYPE, mode = 'exact', approveQuote = true, targets = [] } = req.body || {};
      // Direct or through Relay. The launch scope chooses; the transfer scope's send is Relay only.
      const relay = routeOf(scope, 'fund', req.body && req.body.route) === 'relay';
      if (!['exact', 'topup'].includes(mode)) throw badRequest('mode must be "exact" or "topup"');
      if (!Array.isArray(targets) || !targets.length) throw badRequest('no targets');
      let quoteAddr;
      try { quoteAddr = getAddress(quote); } catch { throw badRequest('quote is not an address'); }
      const decimals = await quoteDecimals(ctx, quoteAddr);
      const owned = new Map(targetWallets(ks, scope).map((w) => [w.id, w]));
      const seen = new Set();
      const parsed = targets.map((t) => {
        const w = owned.get(t && t.walletId);
        if (!w) throw badRequest(`${t && t.walletId} is not one of your ${targetName(scope)} wallets`);
        if (seen.has(w.id)) throw badRequest(`${w.label || w.address} is listed twice`);
        seen.add(w.id);
        try {
          return { walletId: w.id, address: w.address, hypeWei: parseUnits(t.hype || '0', 18).toString(), quoteWei: parseUnits(t.quote || '0', decimals).toString() };
        } catch (e) { throw badRequest(`${w.label || w.address}: ${e.message}`); }
      });
      const src = sourceWallet(ks, scope);
      if (relay && getAddress(quoteAddr) !== getAddress(HYPE)) {
        // Relay moves HYPE only. On the Launch tab an ERC-20 quote would have to follow directly,
        // which shows on chain the link the Relay route is there to keep off it.
        throw badRequest(scope.name === 'transfer'
          ? 'Relay transfer currently supports HYPE only; choose HYPE in the Transfer tab'
          : 'Relay moves HYPE only; with an ERC-20 quote, fund the wallets directly');
      }
      await assertSendsOpen(ctx);
      // An earlier job that failed unconfirmed is not running, so the runner lock
      // does not see it, and balances cannot see a transfer still in the inbox.
      await assertNoPendingSends(ctx, req.user.id, [src.address, ...parsed.map((p) => p.address)]);
      // Nor can either see a Relay deposit that landed but that Relay has not paid out yet.
      if (relay) await assertNoUnfinishedRelay(ctx, req.user.id, parsed.filter((p) => BigInt(p.hypeWei) > 0n).map((p) => p.address));
      const job = ctx.jobs.create(req.user.id, 'fund', { quote: quoteAddr, mode, scope: scope.name, sourceAddress: src.address, relay, approveQuote: scope.approvesRouter && !relay && Boolean(approveQuote), targets: parsed, dryRun: Boolean(ctx.config.dryRun) });
      assertSameMode(ctx, job);
      const started = start(req, job, [src.address, ...parsed.map((p) => p.address)], (h) => relay
        ? runRelayFund(ctx, h, { keystore: ks, scope: { source: src.id } })
        : runFund(ctx, h, { keystore: ks, scope }));
      res.json({ job: publicJob(started) });
    } catch (err) { next(err); }
  });

  r.get('/transfer/fund/:id', (req, res, next) => { try { res.json({ job: publicJob(jobFor(req, 'fund')) }); } catch (e) { next(e); } });
  r.post('/transfer/fund/:id/stop', requireApiKey, (req, res, next) => { try { jobFor(req, 'fund'); ctx.runner.stop(req.user.id, req.params.id); res.json({ ok: true }); } catch (e) { next(e); } });
  r.post('/transfer/fund/:id/resume', requireApiKey, async (req, res, next) => {
    try {
      const job = jobFor(req, 'fund');
      assertSameMode(ctx, job);
      await assertSendsOpen(ctx);
      const ks = keystoreFor(req.user.id);
      const scope = jobScope(job);
      const src = sourceWallet(ks, scope);
      assertJobSource(job, src);
      assertJobTargets(ks, scope, job.data.targets, req.user.id);
      if (job.data.relay) {
        // The wallets this job may still pay; its own Relay requests are its own to wait for.
        const results = job.data.relayResults || {};
        const unpaid = job.data.targets.filter((t) => BigInt(t.hypeWei) > 0n && !['success', 'refund', 'failure'].includes((results[t.walletId] || {}).status));
        await assertNoUnfinishedRelay(ctx, req.user.id, unpaid.map((t) => t.address), { exceptJobId: job.id });
      }
      const started = start(req, job, [src.address, ...job.data.targets.map((t) => t.address)], (h) => job.data.relay
        ? runRelayFund(ctx, h, { keystore: ks, scope: { source: src.id } })
        : runFund(ctx, h, { keystore: ks, scope }));
      res.json({ job: publicJob(started) });
    } catch (e) { next(e); }
  });

  r.post('/transfer/sweep', requireApiKey, async (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const scope = scopeOf(req.body && req.body.scope);
      const { walletIds, token, quote } = req.body || {};
      // Direct, or each wallet's HYPE through Relay (tokens always go directly).
      const relay = routeOf(scope, 'sweep', req.body && req.body.route) === 'relay';
      if (!Array.isArray(walletIds) || !walletIds.length) throw badRequest('no wallets');
      // The scope's target wallets only: its source is the destination and is never swept.
      const src = sourceWallet(ks, scope); // a missing source is a 404 before anything is planned
      const owned = new Map(targetWallets(ks, scope).map((w) => [w.id, w]));
      const seen = new Set();
      const wallets = walletIds.map((id) => {
        const w = owned.get(id);
        if (!w) throw badRequest(`${id} is not one of your ${targetName(scope)} wallets`);
        if (seen.has(w.id)) throw badRequest(`${w.label || w.address} is listed twice`);
        seen.add(w.id);
        return w;
      });
      const tokens = [];
      for (const [name, v] of [['token', token], ['quote', quote]]) {
        if (v === undefined || v === null || v === '') continue;
        let a;
        try { a = getAddress(v); } catch { throw badRequest(`${name} is not an address`); }
        if (a !== HYPE && !tokens.includes(a)) tokens.push(a);
      }
      const accounts = wallets.map((w) => w.address);
      await assertSendsOpen(ctx);
      await assertNoPendingSends(ctx, req.user.id, accounts);
      const job = ctx.jobs.create(req.user.id, 'sweep', { scope: scope.name, sourceAddress: src.address, walletIds: wallets.map((w) => w.id), tokens, ...(relay ? { relay: true } : {}), dryRun: Boolean(ctx.config.dryRun) });
      assertSameMode(ctx, job);
      const started = start(req, job, accounts, (h) => (relay ? runRelaySweep : runSweep)(ctx, h, { keystore: ks, scope }));
      res.json({ job: publicJob(started) });
    } catch (err) { next(err); }
  });

  r.get('/transfer/sweep/:id', (req, res, next) => { try { res.json({ job: publicJob(jobFor(req, 'sweep')) }); } catch (e) { next(e); } });
  r.post('/transfer/sweep/:id/stop', requireApiKey, (req, res, next) => { try { jobFor(req, 'sweep'); ctx.runner.stop(req.user.id, req.params.id); res.json({ ok: true }); } catch (e) { next(e); } });
  r.post('/transfer/sweep/:id/resume', requireApiKey, async (req, res, next) => {
    try {
      const job = jobFor(req, 'sweep');
      assertSameMode(ctx, job);
      await assertSendsOpen(ctx);
      const ks = keystoreFor(req.user.id);
      const scope = jobScope(job);
      assertJobSource(job, sourceWallet(ks, scope));
      assertJobTargets(ks, scope, job.data.walletIds.map((walletId) => ({ walletId })), req.user.id);
      const byId = new Map(targetWallets(ks, scope).map((w) => [w.id, w.address]));
      const accounts = job.data.walletIds.map((id) => byId.get(id));
      // The route is the one the job was started with, never one a resume request names.
      const started = start(req, job, accounts, (h) => (job.data.relay ? runRelaySweep : runSweep)(ctx, h, { keystore: ks, scope }));
      res.json({ job: publicJob(started) });
    } catch (e) { next(e); }
  });

  r.get('/transfer/budget', (req, res, next) => {
    try {
      const scope = scopeOf(req.query && req.query.scope);
      const src = sourceWallet(keystoreFor(req.user.id), scope).address.toLowerCase();
      const since = ctx.now() - DAY_MS;
      let used = 0;
      for (const job of ctx.jobs.list(req.user.id, { limit: Infinity })) {
        for (const s of Object.values(job.steps || {})) {
          if (s.status === 'mined' && s.minedAt >= since && (s.kind === 'transfer' || s.kind === 'approval') && String(s.from).toLowerCase() === src) used += 1;
        }
      }
      res.json({ used, limit: 600 });
    } catch (e) { next(e); }
  });

  return r;
};
