'use strict';
const { loadAddresses } = require('./registry');
const { loadMenu } = require('./rows');
const { listQuotes } = require('./quotes');

function createMontra({ rpc, registry, ttlMs = 60_000, now = Date.now, loaders } = {}) {
  const load = loaders || {
    addresses: () => loadAddresses(rpc, registry),
    menu: async () => loadMenu(rpc, (await cached('addresses')).factory),
    quotes: async () => listQuotes(rpc, await cached('addresses')),
  };
  const cache = new Map();
  async function cached(name, { fresh = false } = {}) {
    const hit = cache.get(name);
    if (!fresh && hit && now() - hit.at < ttlMs) return hit.value;
    const value = await load[name]();
    cache.set(name, { at: now(), value });
    return value;
  }
  return {
    addresses: (o) => cached('addresses', o),
    menu: (o) => cached('menu', o),
    quotes: (o) => cached('quotes', o),
  };
}

module.exports = { createMontra };
