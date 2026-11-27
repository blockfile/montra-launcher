'use strict';
const express = require('express');

module.exports = function montraRoutes(ctx) {
  const r = express.Router();
  r.get('/montra/menu', async (req, res, next) => {
    try {
      const [rows, quotes] = await Promise.all([ctx.montra.menu(), ctx.montra.quotes()]);
      // Only rows that exist, are enabled and are well formed. A malformed row
      // (a fee window with no start fee, or the reverse) must never reach the UI.
      const usable = rows.filter((x) => x.exists && x.enabled && x.wellFormed);
      const tiers = [...new Set(usable.map((x) => x.tierPct))].sort((a, b) => a - b);
      const windows = [...new Set(usable.map((x) => (x.window ? x.window.seconds : 0)))].sort((a, b) => a - b);
      res.json({ quotes, tiers, windows, rows: usable });
    } catch (err) { next(err); }
  });
  return r;
};
