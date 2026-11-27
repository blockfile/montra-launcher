'use strict';
const { getAddress } = require('ethers');
const { FACTORY } = require('./abi');
const { callView, callMany } = require('./call');

// Field names: docs/research/implementation-facts.md §1.2 and §3. Rename here only.
function normalizeRow(id, cfg) {
  const startPips = Number(cfg.earlyBuyFeeStartPips);
  const seconds = Number(cfg.earlyBuyFeeWindow);
  const totalFeePips = Number(cfg.totalFeePips);
  return {
    id,
    quote: getAddress(cfg.quote),
    totalFeePips,
    tierPct: totalFeePips / 10000,
    window: seconds > 0 ? { startPips, seconds } : null,
    enabled: Boolean(cfg.enabled),
    exists: Boolean(cfg.exists),
    wellFormed: (startPips === 0 && seconds === 0) || (startPips > 0 && seconds > 0),
    moduleSetId: Number(cfg.moduleSetId),
    // Wei (base units): 1e9 tokens × 1e18 = 1e27 on every row today (facts §3.3, docs 1590).
    baseSupply: BigInt(cfg.baseSupply ?? 0),
  };
}

async function loadMenu(rpc, factory) {
  const [count] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'configCount' });
  const n = Number(count);
  const results = await callMany(rpc, Array.from({ length: n }, (_, i) => ({ to: factory, iface: FACTORY, fn: 'getConfig', args: [i] })));
  return results.map((r, i) => normalizeRow(i, r[0]));
}

function findRow(menu, { quote, tierPct, windowSec = 0 }) {
  const q = getAddress(quote);
  const hits = menu.filter((r) => r.exists && r.enabled && r.wellFormed && r.quote === q && r.tierPct === tierPct && (r.window ? r.window.seconds : 0) === windowSec);
  if (hits.length > 1) {
    throw new Error(`Montra menu has several rows for ${q} ${tierPct}% ${windowSec}s (ids ${hits.map((r) => r.id).join(', ')}); refusing to guess.`);
  }
  return hits[0] || null;
}

async function getModuleSet(rpc, factory, moduleSetId) {
  const [set] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'getModuleSet', args: [moduleSetId] });
  return { hook: getAddress(set.hook), tokenMaster: getAddress(set.tokenMaster), splitterMaster: getAddress(set.splitterMaster) };
}

module.exports = { loadMenu, findRow, normalizeRow, getModuleSet };
