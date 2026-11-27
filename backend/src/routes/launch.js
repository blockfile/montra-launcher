'use strict';
const express = require('express');
const { requireApiKey } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const { IMAGE_TYPES, LIMITS } = require('../../../shared/inputLimits');
const { preflight, pickInput } = require('../jobs/preflight');
const { runLaunch } = require('../jobs/launch');
const { assertNoPendingSends } = require('../jobs/pending');
const { historyFor } = require('../store/history');
const { publicJob, assertSameMode } = require('./jobView');

const PLAN_TTL_MS = 30 * 60 * 1000;
const RESUMABLE = new Set(['stopped', 'failed', 'needs-reconcile']);
const httpError = (status, message) => Object.assign(new Error(message), { status });

// A launch job's own lookup: a missing, malformed or foreign id is "no such job".
function launchJob(ctx, user, id) {
  let job = null;
  try { job = typeof id === 'string' ? ctx.jobs.get(user, id) : null; } catch { job = null; }
  return job && job.type === 'launch' ? job : null;
}

// Only a fresh, ok, planned launch job can start: anything else means plan again.
function plannedJob(ctx, user, planId) {
  const job = launchJob(ctx, user, planId);
  if (!job || job.status !== 'planned' || !job.data || !job.data.plan || job.data.plan.ok !== true) {
    throw httpError(409, 'There is no launch plan waiting with that id; run Preflight again.');
  }
  if (!(ctx.now() - job.createdAt <= PLAN_TTL_MS)) throw httpError(409, 'This plan is more than 30 minutes old; run Preflight again.');
  return job;
}

// The wallets a launch sends from: the plan's dev wallet and every buying wallet.
const launchAccounts = (plan) => [plan.dev.address, ...(plan.buys || []).map((b) => b.address)];

// True once any step may have been posted (mined, or signed/sent with its bytes on record).
const anyPosted = (job) => Boolean(job.data && job.data.result && job.data.result.launch)
  || Object.values(job.steps || {}).some((s) => s.status === 'mined' || ((s.status === 'signed' || s.status === 'sent') && s.raw));

module.exports = function launchRoutes(ctx) {
  const r = express.Router();
  const start = (user, job, ks) => ctx.runner.start({
    user, job, accounts: launchAccounts(job.data.plan),
    run: (h) => runLaunch(ctx, h, { keystore: ks, history: historyFor(user) }),
  });

  // The raw body parser is mounted on this route alone, after the key check, so an
  // unauthenticated caller never gets 2 MB buffered and /launch/preflight keeps express.json().
  r.post('/launch/logo', requireApiKey, express.raw({ type: () => true, limit: LIMITS.imageBytes + 1024 }), async (req, res, next) => {
    try {
      const type = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!IMAGE_TYPES.includes(type)) return res.status(400).json({ error: 'The logo must be PNG, JPEG, WebP or GIF.' });
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Empty upload.' });
      if (req.body.length > LIMITS.imageBytes) return res.status(400).json({ error: 'The logo must be 2 MB or smaller.' });
      const out = await ctx.metadata.uploadImage(req.body, type);
      return res.json({ uri: out.uri, url: out.url });
    } catch (err) {
      // Montra's own refusal (429 rate limit, 400 bad image) is the caller's to see; its outage is a 502.
      if (err && err.name === 'MetadataError') return res.status(err.status >= 400 && err.status < 500 ? err.status : 502).json({ error: err.message });
      return next(err);
    }
  });

  // Builds the plan and stores it as a 'planned' launch job. Sends nothing.
  r.post('/launch/preflight', requireApiKey, async (req, res, next) => {
    try {
      const input = pickInput(req.body);
      const plan = await preflight(ctx, { keystore: keystoreFor(req.user.id), input });
      if (!plan.ok) return res.status(422).json({ plan });
      const job = ctx.jobs.create(req.user.id, 'launch', { input, plan, dryRun: Boolean(ctx.config.dryRun) });
      ctx.jobs.update(req.user.id, job.id, (j) => { j.status = 'planned'; });
      return res.json({ planId: job.id, plan });
    } catch (err) { return next(err); }
  });

  // LAUNCH + BUY: starts the planned job. A launch is permanent, so it needs confirm: true,
  // a fresh plan made in this DRY_RUN mode for this dev wallet, and no earlier send from any
  // of its wallets that may still land.
  r.post('/launch', requireApiKey, async (req, res, next) => {
    try {
      const { planId, confirm } = req.body || {};
      if (confirm !== true) throw httpError(400, 'A launch is permanent and spends real money: send confirm: true to start it.');
      const user = req.user.id;
      const job = plannedJob(ctx, user, planId);
      assertSameMode(ctx, job);
      const ks = keystoreFor(user);
      const { plan } = job.data;
      if (!plan.dev || String(ks.devWallet().address).toLowerCase() !== String(plan.dev.address).toLowerCase()) {
        throw httpError(409, 'The dev wallet changed since Preflight; run Preflight again.');
      }
      await assertNoPendingSends(ctx, user, launchAccounts(plan));
      // Read again after the await: a second request for this plan may have started it.
      const fresh = plannedJob(ctx, user, planId);
      return res.json({ job: publicJob(start(user, fresh, ks)) });
    } catch (err) { return next(err); }
  });

  r.get('/launch/:id', (req, res) => {
    const job = launchJob(ctx, req.user.id, req.params.id);
    if (!job) return res.status(404).json({ error: 'no such launch' });
    return res.json({ job: publicJob(job) });
  });

  // Resume reconciles: steps that may be on the wire are resent as they are, never re-signed.
  r.post('/launch/:id/resume', requireApiKey, (req, res, next) => {
    try {
      const user = req.user.id;
      const job = launchJob(ctx, user, req.params.id);
      if (!job) throw httpError(404, 'no such launch');
      if (!RESUMABLE.has(job.status)) throw httpError(409, `This launch is ${job.status}; only a stopped, failed or interrupted launch can be resumed.`);
      assertSameMode(ctx, job);
      // Nothing of it ever reached the chain: an old plan is planned again, not resumed.
      if (!anyPosted(job) && !(ctx.now() - job.createdAt <= PLAN_TTL_MS)) {
        throw httpError(409, 'Nothing of this launch was sent, and its plan is more than 30 minutes old; run Preflight again.');
      }
      return res.json({ job: publicJob(start(user, job, keystoreFor(user))) });
    } catch (err) { return next(err); }
  });

  r.get('/launches', (req, res, next) => {
    try { return res.json({ launches: historyFor(req.user.id).list() }); } catch (err) { return next(err); }
  });

  return r;
};
