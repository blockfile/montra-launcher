'use strict';
const express = require('express');
const { getAddress } = require('ethers');
const { requireApiKey } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const T = require('../montra/trade');
const { runSell } = require('../jobs/sell');
const { assertNoPendingSends, assertSendsOpen } = require('../jobs/pending');
const { publicJob, assertSameMode } = require('./jobView');

const MAX_SLIPPAGE_BPS = 5000;
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

module.exports = function sellRoutes(ctx) {
  const r = express.Router();
  const jobFor = (req) => {
    const job = ctx.jobs.get(req.user.id, req.params.id);
    if (!job || job.type !== 'sell') throw Object.assign(new Error('no such job'), { status: 404 });
    return job;
  };
  const start = (req, job, accounts, ks) => ctx.runner.start({ user: req.user.id, job, accounts, run: (h) => runSell(ctx, h, { keystore: ks }) });

  r.post('/sell', requireApiKey, async (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const { token, walletIds, pct, recipient = 'dev', slippageBps = ctx.config.defaultSlippageBps } = req.body || {};
      let tokenAddr;
      try { tokenAddr = getAddress(token); } catch { throw badRequest('token is not an address'); }
      if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw badRequest('pct must be a whole number from 1 to 100');
      if (!['dev', 'self'].includes(recipient)) throw badRequest('recipient must be "dev" or "self"');
      if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) throw badRequest(`slippageBps must be a whole number from 0 to ${MAX_SLIPPAGE_BPS}`);
      if (!Array.isArray(walletIds) || !walletIds.length) throw badRequest('no wallets');
      const own = new Map([ks.devWallet(), ...ks.bundleWallets()].map((w) => [w.id, w]));
      const seen = new Set();
      const wallets = walletIds.map((id) => {
        const w = own.get(id);
        if (!w) throw badRequest(`${id} is not one of your dev or bundle wallets`);
        if (seen.has(w.id)) throw badRequest(`${w.label || w.address} is listed twice`);
        seen.add(w.id);
        return w;
      });
      if ((await ctx.read.call('eth_getCode', [tokenAddr, 'latest'])) === '0x') throw badRequest(`${tokenAddr} has no code on this chain`);
      const { lens } = await ctx.montra.addresses();
      try { await T.tokenView(ctx.read, lens, tokenAddr); } catch { throw badRequest(`${tokenAddr} is not a Montra token`); }
      const accounts = wallets.map((w) => w.address);
      await assertSendsOpen(ctx);
      await assertNoPendingSends(ctx, req.user.id, accounts);
      const job = ctx.jobs.create(req.user.id, 'sell', { token: tokenAddr, walletIds: wallets.map((w) => w.id), pct, recipient, slippageBps, dryRun: Boolean(ctx.config.dryRun) });
      assertSameMode(ctx, job);
      res.json({ job: publicJob(start(req, job, accounts, ks)) });
    } catch (err) { next(err); }
  });

  r.get('/sell/:id', (req, res, next) => { try { res.json({ job: publicJob(jobFor(req)) }); } catch (e) { next(e); } });
  r.post('/sell/:id/stop', requireApiKey, (req, res, next) => { try { jobFor(req); ctx.runner.stop(req.user.id, req.params.id); res.json({ ok: true }); } catch (e) { next(e); } });
  r.post('/sell/:id/resume', requireApiKey, async (req, res, next) => {
    try {
      const job = jobFor(req);
      assertSameMode(ctx, job);
      await assertSendsOpen(ctx);
      const ks = keystoreFor(req.user.id);
      const byId = new Map([ks.devWallet(), ...ks.bundleWallets()].map((w) => [w.id, w.address]));
      const accounts = job.data.walletIds.map((id) => byId.get(id)).filter(Boolean);
      res.json({ job: publicJob(start(req, job, accounts, ks)) });
    } catch (e) { next(e); }
  });

  return r;
};
