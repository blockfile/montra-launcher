'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const MONTRA_RPC = 'https://rpc.montramarkets.xyz';
const ELYSIUM_CHAIN_ID = 99901;

function positiveInt(env, name, fallback, { max } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || (max !== undefined && n > max)) {
    throw new Error(`${name} must be a positive integer${max ? ` no greater than ${max}` : ''} (got "${raw}")`);
  }
  return n;
}

function loadConfig(env = process.env) {
  const dataDir = env.DATA_DIR || path.join(__dirname, '..', 'data');
  const sendRpcUrl = env.SEND_RPC_URL || MONTRA_RPC;
  return Object.freeze({
    dryRun: env.DRY_RUN !== 'false',
    port: positiveInt(env, 'PORT', 3100),
    host: env.HOST || '127.0.0.1',
    chainId: positiveInt(env, 'CHAIN_ID', ELYSIUM_CHAIN_ID),
    sendRpcUrl,
    readRpcUrl: env.READ_RPC_URL || sendRpcUrl,
    montraApiUrl: (env.MONTRA_API_URL || 'https://api.montramarkets.xyz').replace(/\/+$/, ''),
    montraRegistry: env.MONTRA_REGISTRY || '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7',
    explorerUrl: env.EXPLORER_URL || '',
    keystorePassphrase: env.KEYSTORE_PASSPHRASE || undefined,
    apiKey: env.API_KEY || undefined,
    maxWallets: positiveInt(env, 'MAX_WALLETS', 25),
    firstBuyMaxSupplyPct: positiveInt(env, 'FIRST_BUY_MAX_SUPPLY_PCT', 10, { max: 100 }),
    defaultSlippageBps: positiveInt(env, 'DEFAULT_SLIPPAGE_BPS', 100, { max: 5000 }),
    sendPerMin: positiveInt(env, 'SEND_PER_MIN', 18, { max: 20 }),
    sendGapMs: positiveInt(env, 'SEND_GAP_MS', 3100),
    approvalsPerMin: positiveInt(env, 'APPROVALS_PER_MIN', 9, { max: 10 }),
    transfersPerMin: positiveInt(env, 'TRANSFERS_PER_MIN', 10, { max: 40 }),
    receiptPollMs: positiveInt(env, 'RECEIPT_POLL_MS', 750),
    receiptTimeoutMs: positiveInt(env, 'RECEIPT_TIMEOUT_MS', 180000),
    dataDir,
    keystorePath: env.KEYSTORE_PATH || path.join(dataDir, 'wallets.keystore.json'),
    historyPath: env.HISTORY_PATH || path.join(dataDir, 'history.json'),
    usersPath: env.USERS_PATH || path.join(dataDir, 'users.json'),
    jobsDir: env.JOBS_DIR || path.join(dataDir, 'jobs'),
    archiveMax: positiveInt(env, 'ARCHIVE_MAX', 100),
    adminUsers: (env.ADMIN_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  });
}

function validateForBoot(cfg) {
  if (cfg.chainId !== ELYSIUM_CHAIN_ID) throw new Error(`CHAIN_ID must be ${ELYSIUM_CHAIN_ID} (Elysium); got ${cfg.chainId}`);
  if (!cfg.dryRun && !cfg.keystorePassphrase) throw new Error('DRY_RUN=false needs KEYSTORE_PASSPHRASE');
  if (!cfg.dryRun && !cfg.apiKey) throw new Error('DRY_RUN=false needs API_KEY');
}

const config = loadConfig();
module.exports = Object.freeze({ ...config, loadConfig, validateForBoot });
