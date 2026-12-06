'use strict';
const path = require('path');
const express = require('express');
const auth = require('./src/middleware/auth');

function createApp(ctx) {
  const app = express();
  app.set('json replacer', (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  app.use(express.json({ limit: '256kb' }));
  // Public and registered directly on the app, before identify: it answers who the
  // caller is without ever refusing them. activity.admin.test.js reads it off the app.
  app.get('/api/health', require('./src/routes/health')(ctx));
  const api = express.Router();
  api.use(auth.identify);
  api.use(require('./src/routes/montra')(ctx));
  api.use(require('./src/routes/wallets')(ctx));
  api.use(require('./src/routes/transfer')(ctx));
  api.use(require('./src/routes/launch')(ctx));
  api.use(require('./src/routes/sell')(ctx));
  api.use(require('./src/routes/jobs')(ctx));
  api.use(require('./src/routes/season')(ctx));
  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
  const dist = path.join(__dirname, '..', 'frontend', 'dist');
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (req, res, next) => res.sendFile(path.join(dist, 'index.html'), (err) => err && next()));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || 500;
    if (status >= 500) console.error('[montra-launcher] request error:', err.message);
    res.status(status).json({ error: err.message, revert: err.revert ? err.revert.name : undefined });
  });
  return app;
}

async function main() {
  const config = require('./src/config');
  config.validateForBoot(config);
  const { createContext } = require('./src/context');
  const ctx = createContext({ config });
  const chainId = Number(BigInt(await ctx.read.call('eth_chainId')));
  if (chainId !== config.chainId) throw new Error(`RPC answered chain ${chainId}, expected ${config.chainId}`);
  const interrupted = ctx.jobs.markInterrupted();
  if (interrupted.length) console.log(`[montra-launcher] ${interrupted.length} job(s) were interrupted by a restart and need Resume`);
  // Season campaigns that were running pick up where they left off. Never fatal: a campaign that
  // cannot be resumed must not keep the console from starting.
  try {
    const { resumed, parked } = ctx.season.runner.resumeAll();
    if (resumed.length || parked.length) console.log(`[montra-launcher] season: ${resumed.length} campaign(s) resumed, ${parked.length} left paused`);
  } catch (err) {
    console.error(`[montra-launcher] season campaigns could not be resumed: ${err.message}`);
  }
  const app = createApp(ctx);
  app.listen(config.port, config.host, () => console.log(`[montra-launcher] http://${config.host}:${config.port} (DRY_RUN=${config.dryRun})`));
}

if (require.main === module) main().catch((err) => { console.error(`[montra-launcher] ${err.message}`); process.exit(1); });

module.exports = { createApp };
