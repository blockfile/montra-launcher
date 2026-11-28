'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SCOPES, scopeOf, sourceWallet, targetWallets, rolesOf } = require('./scopes');

test('two scopes, sharing no role', () => {
  assert.deepEqual(Object.keys(SCOPES).sort(), ['launch', 'transfer']);
  assert.deepEqual([SCOPES.launch.source, SCOPES.launch.targets], ['dev', 'bundle']);
  assert.deepEqual([SCOPES.transfer.source, SCOPES.transfer.targets], ['source', 'dest']);
  const a = new Set(rolesOf(SCOPES.launch));
  for (const r of rolesOf(SCOPES.transfer)) assert.equal(a.has(r), false, r);
});

test('only the launch scope approves the router', () => {
  assert.equal(SCOPES.launch.approvesRouter, true);
  assert.equal(SCOPES.transfer.approvesRouter, false);
});

test('scopeOf defaults to launch for a missing scope', () => {
  for (const v of [undefined, null, '']) assert.equal(scopeOf(v), SCOPES.launch);
  assert.equal(scopeOf('transfer'), SCOPES.transfer);
});

test('scopeOf refuses anything else with a 400', () => {
  for (const v of ['Transfer', 'dev', 'toString', '__proto__', 1, {}]) {
    assert.throws(() => scopeOf(v), (e) => e.status === 400 && /scope must be/.test(e.message), String(v));
  }
});

test('the scope objects cannot be changed', () => {
  assert.throws(() => { 'use strict'; SCOPES.transfer.source = 'dev'; });
  assert.equal(SCOPES.transfer.source, 'source');
});

const fakeKs = (wallets) => ({
  walletWithRole: (role) => wallets.find((w) => w.role === role) || null,
  walletsWithRole: (role) => wallets.filter((w) => w.role === role),
});

test('sourceWallet and targetWallets read the scope roles', () => {
  const ks = fakeKs([
    { id: 'd', role: 'dev' }, { id: 'b1', role: 'bundle' },
    { id: 's', role: 'source' }, { id: 'x1', role: 'dest' }, { id: 'x2', role: 'dest' },
  ]);
  assert.equal(sourceWallet(ks, SCOPES.launch).id, 'd');
  assert.equal(sourceWallet(ks, SCOPES.transfer).id, 's');
  assert.deepEqual(targetWallets(ks, SCOPES.launch).map((w) => w.id), ['b1']);
  assert.deepEqual(targetWallets(ks, SCOPES.transfer).map((w) => w.id), ['x1', 'x2']);
});

test('a missing source is a 404 that says which wallet', () => {
  const ks = fakeKs([]);
  assert.throws(() => sourceWallet(ks, SCOPES.transfer), (e) => e.status === 404 && /no source wallet yet/.test(e.message));
  assert.throws(() => sourceWallet(ks, SCOPES.launch), (e) => e.status === 404 && /no dev wallet yet/.test(e.message));
});
