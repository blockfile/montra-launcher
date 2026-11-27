'use strict';
const express = require('express');
const { requireApiKey } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const { IMAGE_TYPES, LIMITS } = require('../../../shared/inputLimits');
const { preflight, pickInput } = require('../jobs/preflight');

module.exports = function launchRoutes(ctx) {
  const r = express.Router();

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

  return r;
};
