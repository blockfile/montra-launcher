'use strict';
const express = require('express');
const { requireApiKey } = require('../middleware/auth');
const { publicJob } = require('./jobView');

const TYPES = new Set(['fund', 'sweep', 'launch', 'sell']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

module.exports = function jobsRoutes(ctx) {
  const r = express.Router();

  // The caller's recent jobs, newest first, every step's raw stripped (publicJob). The
  // pending-send guard's 409 names a job by id; this is how the console finds it again from
  // any browser. ?type= one of fund, sweep, launch, sell; ?limit= 1-100 (default 20).
  r.get('/jobs', requireApiKey, (req, res, next) => {
    try {
      const { type, limit } = req.query;
      if (type !== undefined && type !== '' && !(typeof type === 'string' && TYPES.has(type))) {
        throw badRequest(`type must be one of ${[...TYPES].join(', ')}`);
      }
      let n = DEFAULT_LIMIT;
      if (limit !== undefined && limit !== '') {
        n = typeof limit === 'string' && /^[0-9]+$/.test(limit) ? Number(limit) : NaN;
        if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) throw badRequest(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
      }
      const jobs = ctx.jobs.list(req.user.id, { type: type || undefined, limit: n }).map(publicJob);
      res.json({ jobs });
    } catch (err) { next(err); }
  });

  return r;
};
