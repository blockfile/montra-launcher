import test from 'node:test';
import assert from 'node:assert/strict';
import { SCOPES, scopeOf } from './scopes.js';

test('each scope names its source and target roles', () => {
  assert.equal(SCOPES.launch.source, 'dev');
  assert.equal(SCOPES.launch.targets, 'bundle');
  assert.equal(SCOPES.transfer.source, 'source');
  assert.equal(SCOPES.transfer.targets, 'dest');
});

test('only launch approves the router', () => {
  assert.equal(SCOPES.launch.approvesRouter, true);
  assert.equal(SCOPES.transfer.approvesRouter, false);
});

test('launch keeps exactly its two old job keys; transfer uses different ones', () => {
  assert.deepEqual(SCOPES.launch.jobKeys, { fund: 'montra-launcher.fundJob', sweep: 'montra-launcher.sweepJob' });
  assert.notEqual(SCOPES.transfer.jobKeys.fund, SCOPES.launch.jobKeys.fund);
  assert.notEqual(SCOPES.transfer.jobKeys.sweep, SCOPES.launch.jobKeys.sweep);
});

test('scopeOf: transfer is transfer, everything else is launch', () => {
  assert.equal(scopeOf('transfer'), SCOPES.transfer);
  assert.equal(scopeOf(), SCOPES.launch);
  assert.equal(scopeOf('x'), SCOPES.launch);
});

test('routes: launch offers direct and relay for both, direct first; transfer sends through Relay only and sweeps directly only', () => {
  assert.deepEqual(SCOPES.launch.routes, { fund: ['direct', 'relay'], sweep: ['direct', 'relay'] });
  assert.deepEqual(SCOPES.transfer.routes, { fund: ['relay'], sweep: ['direct'] });
});
