'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadConfig, validateForBoot } = require('./config');

test('defaults are safe: dry run on, Montra endpoints, Elysium', () => {
  const c = loadConfig({});
  assert.equal(c.dryRun, true);
  assert.equal(c.chainId, 99901);
  assert.equal(c.sendRpcUrl, 'https://rpc.montramarkets.xyz');
  assert.equal(c.readRpcUrl, 'https://rpc.montramarkets.xyz');
  assert.equal(c.montraApiUrl, 'https://api.montramarkets.xyz');
  assert.equal(c.montraRegistry, '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7');
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 3100);
  assert.equal(c.maxWallets, 25);
  assert.equal(c.firstBuyMaxSupplyPct, 10);
  assert.equal(c.defaultSlippageBps, 100);
  assert.equal(c.sendPerMin, 18);
  assert.equal(c.sendGapMs, 3100);
  assert.equal(c.approvalsPerMin, 9);
  assert.equal(c.transfersPerMin, 10);
  assert.equal(c.receiptPollMs, 750);
  assert.ok(Object.isFrozen(c));
});

test('READ_RPC_URL falls back to SEND_RPC_URL', () => {
  const c = loadConfig({ SEND_RPC_URL: 'https://example.invalid/rpc' });
  assert.equal(c.readRpcUrl, 'https://example.invalid/rpc');
});

test('DRY_RUN only turns off on the exact string "false"', () => {
  assert.equal(loadConfig({ DRY_RUN: 'false' }).dryRun, false);
  assert.equal(loadConfig({ DRY_RUN: 'FALSE' }).dryRun, true);
  assert.equal(loadConfig({ DRY_RUN: '0' }).dryRun, true);
});

test('a live config without a passphrase or API key refuses to boot', () => {
  assert.throws(() => validateForBoot(loadConfig({ DRY_RUN: 'false', API_KEY: 'k' })), /KEYSTORE_PASSPHRASE/);
  assert.throws(() => validateForBoot(loadConfig({ DRY_RUN: 'false', KEYSTORE_PASSPHRASE: 'p' })), /API_KEY/);
  validateForBoot(loadConfig({ DRY_RUN: 'false', KEYSTORE_PASSPHRASE: 'p', API_KEY: 'k' }));
  validateForBoot(loadConfig({}));
});

test('a chain id other than 99901 is refused', () => {
  assert.throws(() => validateForBoot(loadConfig({ CHAIN_ID: '1' })), /99901/);
});

test('numeric env must be a positive integer', () => {
  assert.throws(() => loadConfig({ MAX_WALLETS: 'lots' }), /MAX_WALLETS/);
  assert.throws(() => loadConfig({ FIRST_BUY_MAX_SUPPLY_PCT: '0' }), /FIRST_BUY_MAX_SUPPLY_PCT/);
});

test('FIRST_BUY_MAX_SUPPLY_PCT may not exceed 100', () => {
  assert.throws(() => loadConfig({ FIRST_BUY_MAX_SUPPLY_PCT: '101' }), /FIRST_BUY_MAX_SUPPLY_PCT/);
});

test('keys read by the copied modules: paths default under dataDir, ADMIN_USERS is trimmed and lowercased', () => {
  const c = loadConfig({});
  assert.equal(c.dataDir, path.join(__dirname, '..', 'data'));
  assert.equal(c.keystorePath, path.join(c.dataDir, 'wallets.keystore.json'));
  assert.equal(c.historyPath, path.join(c.dataDir, 'history.json'));
  assert.equal(c.usersPath, path.join(c.dataDir, 'users.json'));
  assert.equal(c.jobsDir, path.join(c.dataDir, 'jobs'));
  assert.equal(c.archiveMax, 100);
  assert.equal(c.explorerUrl, '');
  assert.deepEqual(c.adminUsers, []);
  assert.deepEqual(loadConfig({ ADMIN_USERS: ' Alice, bob ,,' }).adminUsers, ['alice', 'bob']);
});

test('Relay: the deposit fee cap and the delivery wait have safe defaults, and a bad value refuses to load', () => {
  const c = loadConfig({});
  assert.equal(c.relayMaxFeeBps, 100);
  assert.equal(c.relayMaxFeeWei, 2_000_000_000_000_000n); // 0.002 HYPE
  assert.equal(c.relayStatusPollMs, 3000);
  assert.equal(c.relayStatusTimeoutMs, 120000);
  assert.equal(c.relayWalletsPerMin, 4);
  assert.equal(loadConfig({ RELAY_WALLETS_PER_MIN: '3' }).relayWalletsPerMin, 3);
  assert.equal(loadConfig({ RELAY_MAX_FEE_HYPE: '0.0005' }).relayMaxFeeWei, 500_000_000_000_000n);
  assert.equal(c.relaySweepMinWei, 2_000_000_000_000_000n); // 0.002 HYPE
  assert.equal(loadConfig({ RELAY_SWEEP_MIN_HYPE: '0.01' }).relaySweepMinWei, 10_000_000_000_000_000n);
  assert.throws(() => loadConfig({ RELAY_MAX_FEE_HYPE: 'a lot' }), /RELAY_MAX_FEE_HYPE/);
  assert.throws(() => loadConfig({ RELAY_MAX_FEE_BPS: '10001' }), /RELAY_MAX_FEE_BPS/);
});
