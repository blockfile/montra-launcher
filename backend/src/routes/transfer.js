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
const { assertNoPendingSends, assertSendsOpen } = require('../jobs/pending');
const { publicJob, assertSameMode } = require('./jobView');

const DAY_MS = 24 * 60 * 60 * 1000;
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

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
      const { quote = HYPE, mode = 'exact', approveQuote = true, targets = [] } = req.body || {};
      if (!['exact', 'topup'].includes(mode)) throw badRequest('mode must be "exact" or "topup"');
      if (!Array.isArray(targets) || !targets.length) throw badRequest('no targets');
      let quoteAddr;
      try { quoteAddr = getAddress(quote); } catch { throw badRequest('quote is not an address'); }
      const decimals = await quoteDecimals(ctx, quoteAddr);
      const bundle = new Map(ks.bundleWallets().map((w) => [w.id, w]));
      const seen = new Set();
      const parsed = targets.map((t) => {
        const w = bundle.get(t && t.walletId);
        if (!w) throw badRequest(`${t && t.walletId} is not one of your bundle wallets`);
        if (seen.has(w.id)) throw badRequest(`${w.label || w.address} is listed twice`);
        seen.add(w.id);
        try {
          return { walletId: w.id, address: w.address, hypeWei: parseUnits(t.hype || '0', 18).toString(), quoteWei: parseUnits(t.quote || '0', decimals).toString() };
        } catch (e) { throw badRequest(`${w.label || w.address}: ${e.message}`); }
      });
      const dev = ks.devWallet();
      await assertSendsOpen(ctx);
      // An earlier job that failed unconfirmed is not running, so the runner lock
      // does not see it, and balances cannot see a transfer still in the inbox.
      await assertNoPendingSends(ctx, req.user.id, [dev.address, ...parsed.map((p) => p.address)]);
      const job = ctx.jobs.create(req.user.id, 'fund', { quote: quoteAddr, mode, approveQuote: Boolean(approveQuote), targets: parsed, dryRun: Boolean(ctx.config.dryRun) });
      assertSameMode(ctx, job);
      const started = start(req, job, [dev.address, ...parsed.map((p) => p.address)], (h) => runFund(ctx, h, { keystore: ks }));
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
      const started = start(req, job, [ks.devWallet().address, ...job.data.targets.map((t) => t.address)], (h) => runFund(ctx, h, { keystore: ks }));
      res.json({ job: publicJob(started) });
    } catch (e) { next(e); }
  });

  r.post('/transfer/sweep', requireApiKey, async (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const { walletIds, token, quote } = req.body || {};
      if (!Array.isArray(walletIds) || !walletIds.length) throw badRequest('no wallets');
      // Bundle wallets only: the dev wallet is the destination and is never swept.
      const bundle = new Map(ks.bundleWallets().map((w) => [w.id, w]));
      const seen = new Set();
      const wallets = walletIds.map((id) => {
        const w = bundle.get(id);
        if (!w) throw badRequest(`${id} is not one of your bundle wallets`);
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
      const job = ctx.jobs.create(req.user.id, 'sweep', { walletIds: wallets.map((w) => w.id), tokens, dryRun: Boolean(ctx.config.dryRun) });
      assertSameMode(ctx, job);
      const started = start(req, job, accounts, (h) => runSweep(ctx, h, { keystore: ks }));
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
      const byId = new Map(ks.bundleWallets().map((w) => [w.id, w.address]));
      const accounts = job.data.walletIds.map((id) => byId.get(id)).filter(Boolean);
      const started = start(req, job, accounts, (h) => runSweep(ctx, h, { keystore: ks }));
      res.json({ job: publicJob(started) });
    } catch (e) { next(e); }
  });

  r.get('/transfer/budget', (req, res, next) => {
    try {
      const dev = keystoreFor(req.user.id).devWallet().address.toLowerCase();
      const since = ctx.now() - DAY_MS;
      let used = 0;
      for (const job of ctx.jobs.list(req.user.id, { limit: Infinity })) {
        for (const s of Object.values(job.steps || {})) {
          if (s.status === 'mined' && s.minedAt >= since && (s.kind === 'transfer' || s.kind === 'approval') && String(s.from).toLowerCase() === dev) used += 1;
        }
      }
      res.json({ used, limit: 600 });
    } catch (e) { next(e); }
  });

  return r;
};
