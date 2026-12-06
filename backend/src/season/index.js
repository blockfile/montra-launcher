'use strict';

// The Season tab's place on the context: ctx.season = { stores, storeFor, runner }. Built once per
// context, and on first use for a context assembled by hand (tests), from config.dataDir or, when
// that is not set, the directory the jobs live beside.

const path = require('path');
const { createStores } = require('./store');
const { createSeasonRunner } = require('./runner');

function attach(ctx, overrides = {}) {
  if (ctx.season) return ctx.season;
  let season = null;
  const build = () => {
    if (season) return season;
    const dataDir = ctx.config.dataDir || (ctx.config.jobsDir ? path.dirname(ctx.config.jobsDir) : null);
    const stores = createStores({ dataDir, now: ctx.now || Date.now });
    season = { stores, storeFor: stores.storeFor, runner: createSeasonRunner({ ctx, stores, ...overrides }) };
    return season;
  };
  // Lazy: a context that never touches the Season tab needs no data directory.
  ctx.season = {
    get stores() { return build().stores; },
    get runner() { return build().runner; },
    storeFor: (userId) => build().storeFor(userId),
  };
  return ctx.season;
}

module.exports = { attach };
