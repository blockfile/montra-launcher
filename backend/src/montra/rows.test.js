'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMenu, findRow, getModuleSet, normalizeRow } = require('./rows');
const { FACTORY, HYPE } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const FACTORY_ADDR = '0x0000000000000000000000000000000000000f01';
const MONTRA = '0x00000000000000000000000000000000000000aa';

// Field values by the names normalizeRow reads (implementation-facts.md §1.2 / §3).
const RAW = [
  { quote: HYPE, totalFeePips: 10000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, enabled: true, exists: true, moduleSetId: 1 },
  { quote: HYPE, totalFeePips: 20000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, enabled: true, exists: true, moduleSetId: 1 },
  { quote: HYPE, totalFeePips: 10000, earlyBuyFeeStartPips: 990000, earlyBuyFeeWindow: 5, enabled: true, exists: true, moduleSetId: 1 },
  { quote: MONTRA, totalFeePips: 10000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, enabled: false, exists: true, moduleSetId: 2 },
];

function encodeConfig(fields) {
  const out = FACTORY.getFunction('getConfig').outputs[0];
  const comps = out.components || [];
  return [comps.map((c) => (c.name in fields ? fields[c.name] : zeroFor(c)))];
}
function zeroFor(c) {
  if (c.baseType === 'address') return '0x0000000000000000000000000000000000000000';
  if (c.baseType === 'bool') return false;
  if (c.baseType === 'tuple') return c.components.map(zeroFor);
  if (c.baseType === 'array') return [];
  if (c.baseType.startsWith('bytes')) return '0x' + '00'.repeat(Number(c.baseType.slice(5)) || 0);
  if (c.baseType === 'string') return '';
  return 0n;
}

function menuRpc() {
  return fakeRpc({ eth_call: ethCallHandler({ [FACTORY_ADDR]: { iface: FACTORY, fns: {
    configCount: () => [BigInt(RAW.length)],
    getConfig: ([i]) => encodeConfig(RAW[Number(i)]),
    getModuleSet: () => [['0x0000000000000000000000000000000000000f09', '0x0000000000000000000000000000000000000f0a', '0x0000000000000000000000000000000000000f0b', true]],
  } } }) });
}

test('loads every row and normalizes tier and window', async () => {
  const menu = await loadMenu(menuRpc(), FACTORY_ADDR);
  assert.equal(menu.length, 4);
  assert.deepEqual(pick(menu[0]), { id: 0, quote: HYPE, tierPct: 1, window: null, enabled: true });
  assert.deepEqual(pick(menu[2]), { id: 2, quote: HYPE, tierPct: 1, window: { startPips: 990000, seconds: 5 }, enabled: true });
});

test('normalizeRow exposes baseSupply as a bigint in wei (facts §3.3: 1e9 tokens = 1e27)', async () => {
  const r = normalizeRow(7, { ...RAW[0], baseSupply: 1000000000000000000000000000n });
  assert.equal(typeof r.baseSupply, 'bigint');
  assert.equal(r.baseSupply, 10n ** 27n);
  // and through the real decode path: getConfig's 3rd field
  RAW.push({ ...RAW[0], baseSupply: 10n ** 27n });
  try {
    const menu = await loadMenu(menuRpc(), FACTORY_ADDR);
    assert.equal(menu[4].baseSupply, 10n ** 27n);
    assert.equal(menu[0].baseSupply, 0n);
  } finally { RAW.pop(); }
});

test('findRow matches quote, tier and window, enabled rows only', async () => {
  const menu = await loadMenu(menuRpc(), FACTORY_ADDR);
  assert.equal(findRow(menu, { quote: HYPE, tierPct: 2, windowSec: 0 }).id, 1);
  assert.equal(findRow(menu, { quote: HYPE, tierPct: 1, windowSec: 5 }).id, 2);
  assert.equal(findRow(menu, { quote: MONTRA, tierPct: 1, windowSec: 0 }), null);
  assert.equal(findRow(menu, { quote: HYPE, tierPct: 3, windowSec: 0 }), null);
});

test('getModuleSet returns the three module addresses, checksummed', async () => {
  const m = await getModuleSet(menuRpc(), FACTORY_ADDR, 1);
  assert.deepEqual(Object.keys(m), ['hook', 'tokenMaster', 'splitterMaster']);
  assert.match(m.hook, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(m.hook.toLowerCase(), '0x0000000000000000000000000000000000000f09');
});

const row = (o) => ({ id: 0, quote: HYPE, totalFeePips: 10000, tierPct: 1, window: null, enabled: true, exists: true, wellFormed: true, moduleSetId: 1, ...o });

test('findRow refuses duplicates instead of taking the first', () => {
  const menu = [row({ id: 3 }), row({ id: 7 })];
  assert.throws(() => findRow(menu, { quote: HYPE, tierPct: 1, windowSec: 0 }), /several rows.*ids 3, 7\); refusing to guess/);
});

test('findRow ignores an enabled row that does not exist', () => {
  assert.equal(findRow([row({ exists: false })], { quote: HYPE, tierPct: 1, windowSec: 0 }), null);
});

test('a malformed (start > 0, window 0) row is skipped', async () => {
  RAW.push({ quote: HYPE, totalFeePips: 30000, earlyBuyFeeStartPips: 990000, earlyBuyFeeWindow: 0, enabled: true, exists: true, moduleSetId: 1 });
  try {
    const menu = await loadMenu(menuRpc(), FACTORY_ADDR);
    assert.equal(menu[4].wellFormed, false);
    assert.equal(findRow(menu, { quote: HYPE, tierPct: 3, windowSec: 0 }), null);
  } finally { RAW.pop(); }
});

test('same quote, tier and seconds with different starts is ambiguous', () => {
  const w = (startPips) => ({ window: { startPips, seconds: 5 } });
  const menu = [row({ id: 1, ...w(990000) }), row({ id: 2, ...w(500000) })];
  assert.throws(() => findRow(menu, { quote: HYPE, tierPct: 1, windowSec: 5 }), /several rows/);
});

function pick({ id, quote, tierPct, window, enabled }) { return { id, quote, tierPct, window, enabled }; }
