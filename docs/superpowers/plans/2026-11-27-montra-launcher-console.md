# montra-launcher Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the montra-launcher console. A Transfer page funds and sweeps the operator's wallets. A Launch page launches a token on Montra (Elysium, chain 99901) with the creator's first buy, then sends paced buys from the wallets, and sells.

**Architecture:** npm workspaces (`backend` CommonJS Express, `frontend` React 19 + Vite ESM, `shared` pure CommonJS loaded by both). Chain-agnostic modules (keystore, archive, users, auth, stores, UI shell) are copied from `D:\projects\pons-launcher` following `docs/research/copy-manifest.md`. Everything chain-facing is new:

- `rpc/`: a raw JSON-RPC client;
- `send/`: fees, a global scheduler, a per-account serial sender, a receipt poller and a dry-run guard;
- `montra/`: ABIs, registry, launch menu, launch builder and predictions, trade builders, anti-snipe reads, metadata upload, error decoding;
- `jobs/`: persisted, resumable money jobs: fund, sweep, launch, sell.

**Tech Stack:** Node ≥ 20 (dev machine runs 24), ethers ^6.13.5 (used for ABI coding, hashing and offline signing only; never its provider or fee population), express ^4.21.2, dotenv ^16.4.7, React ^19.2.8, Vite ^8.1.5, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-27-montra-launcher-console-design.md`. Read it before any task.

**Reference sheets** (authoritative for exact values):

- `docs/research/implementation-facts.md`: Montra ABI fragments and selectors, prediction formulas and test vectors, menu rows, calldata recipes, the RPC refusal shape, `/health`, the metadata API, gas.
- `docs/research/copy-manifest.md`: for every pons-launcher file to copy, its exports, the exact trims and its tests.
- `docs/research/launch-path.md`, `docs/research/trading-and-sending.md`: research with docs line citations.
- `docs/montra/abis.json`, `docs/montra/llms-full.txt`: Montra's ABIs and docs.

## Global Constraints

- **Chain:** Elysium, `chainId 99901`, gas token HYPE (18 decimals). HYPE as a quote is the zero address `0x0000000000000000000000000000000000000000`.
- **Banned strings:** no `pons`, `ponsfamily`, `Robinhood`, `rhbond`, `4663` or `WETH`, in any case, anywhere outside `docs/`. "ETH" as the gas token is written "HYPE". The rebrand test from Task 1 enforces this on every run.
- **Fee fields:** every transaction is built complete before signing: `type: 2`, `chainId: 99901`, `maxPriorityFeePerGas: 0n`, `maxFeePerGas = max(2 × latest baseFeePerGas, ceil(1.1 × base))`, an explicit `nonce` and an explicit `gasLimit`. Never call an ethers provider's `sendTransaction`, `populateTransaction` or `getFeeData`.
- **One send path:** every `eth_sendRawTransaction` goes to `config.sendRpcUrl` (default `https://rpc.montramarkets.xyz`).
- **Live addresses:** read from the registry `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7`. Never hard-code factory / router / lens / hook / pool manager / quote registry addresses in `src/`; tests may use the values from the facts sheet as fixtures.
- **Wallet roles:** `dev` (one per user) and `bundle` (at most `MAX_WALLETS`, default 25). Only plain EOAs: refuse any wallet with code, and never build a type-4 transaction.
- **`DRY_RUN` defaults to true.** In dry run nothing reaches `eth_sendRawTransaction`, and the dry-run guard test proves it.
- **No live sends while building.** Tests use fake RPCs only. Opt-in live checks are read-only. The first real transaction needs the user's explicit approval, and is out of this plan.
- **Out of scope:**
  - never port Relay funding, v2/v3/v4/v5/v6/v7/v8, wallet seasoning, the seasoned handoff, dispersers or distributor contracts, the take-profit dApp, or holder-fee claiming;
  - never copy `backend/data/`, `.env` or any `*.keystore.json` from pons-launcher.
- **Pacing defaults:**
  - `SEND_PER_MIN=18`, `SEND_GAP_MS=3100`;
  - approvals ≤ 9 a minute, plain transfers ≤ 10 a minute;
  - receipt polling every 750 ms, in batches of ≤ 50.
- **Launch defaults:** `FIRST_BUY_MAX_SUPPLY_PCT=10`, `DEFAULT_SLIPPAGE_BPS=100`; wallet buys never run inside an anti-snipe window.
- **Module styles:** CommonJS (`'use strict'; module.exports = …`) in backend and shared; ESM in frontend. `shared/*.js` may not `require` anything, because it has to load in a browser.
- **Tests:** `node --test`. Backend: `cd backend && npm test`. Frontend helpers: `cd frontend && npm test`. Root `npm test` runs both.
- **Commits:** one commit per task at minimum, with a conventional message. Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push (the user decides when).

---

## File map

```
package.json                       workspaces, root scripts                         (Task 1)
ecosystem.config.js                pm2, one fork instance                            (Task 23)
README.md                          what it is, quick start, safety                   (Task 1, completed Task 23)
.env.example → backend/.env.example                                                  (Task 2)
deploy/nginx.conf                  TLS + basic auth, placeholder host               (Task 23)
backend/
  package.json                                                                       (Task 1)
  server.js                        express app, static frontend, boot checks        (Task 14)
  scripts/user.js archive.js       copied                                            (Task 3)
  scripts/check-live.js            read-only live checks                             (Task 23)
  test/rebrand.test.js             banned-string guard                              (Task 1)
  test/helpers/fakeRpc.js clock.js fakeFetch.js                                     (Task 4)
  src/config.js                    env → frozen config, boot validation              (Task 2)
  src/context.js                   wires every service for routes and jobs           (Task 14)
  src/rpc/client.js                JSON-RPC over fetch, RpcError, read backoff       (Task 4)
  src/send/dryrun.js               guard: no send methods in dry run                 (Task 4)
  src/send/fees.js                 type-2 fields                                    (Task 5)
  src/send/scheduler.js            global pacing                                     (Task 5)
  src/montra/abis.json             copy of docs/montra/abis.json                    (Task 6)
  src/montra/abi.js                Interfaces                                        (Task 6)
  src/montra/errors.js             refusal → action, revert → message               (Task 6)
  src/send/nonces.js receipts.js sender.js                                          (Task 7)
  src/montra/registry.js quotes.js rows.js index.js                                 (Task 8)
  src/montra/launch.js             params, predictions, simulate, decode             (Task 9)
  src/montra/trade.js antisnipe.js                                                  (Task 10)
  src/montra/metadata.js           Montra metadata API                              (Task 11)
  src/jobs/store.js runner.js steps.js                                              (Task 13)
  src/wallets/keystore.js (copied) balances.js                                      (Task 3, Task 14)
  src/users/users.js  src/middleware/auth.js  src/store/activity.js history.js (copied) (Task 3)
  src/routes/health.js montra.js wallets.js                                         (Task 14)
  src/jobs/fund.js  src/routes/transfer.js                                          (Task 15)
  src/jobs/sweep.js  (routes/transfer.js)                                           (Task 16)
  src/jobs/preflight.js  src/routes/launch.js                                       (Task 17)
  src/jobs/launch.js  (routes/launch.js)                                            (Task 18)
  src/jobs/sell.js  src/routes/sell.js                                              (Task 19)
shared/inputLimits.js feeRoute.js units.js supplyShare.js (+ tests)                 (Task 12)
frontend/                                                                            (Tasks 20-22)
```

---

### Task 1: Repo scaffold and the rebrand guard

**Files:**
- Create: `package.json`, `backend/package.json`, `frontend/package.json`, `README.md`
- Create: `backend/test/rebrand.test.js`
- Create: `shared/.gitkeep` (removed in Task 12)

**Interfaces:**
- Produces:
  - `npm test` at the root runs the backend tests (`src/**/*.test.js`, `test/**/*.test.js`, `../shared/*.test.js`) and the frontend tests (`src/**/*.test.js`);
  - the rebrand test fails on any banned string outside `docs/`.

- [ ] **Step 1: Write the root and workspace manifests**

`package.json`:
```json
{
  "name": "montra-launcher",
  "version": "0.1.0",
  "private": true,
  "description": "Launch a token on Montra (Elysium) with the creator's first buy, then buy, sell, fund and sweep from your own wallets.",
  "workspaces": ["backend", "frontend"],
  "scripts": {
    "dev": "concurrently -n api,web -c blue,magenta \"npm:dev:api\" \"npm:dev:web\"",
    "dev:api": "npm run dev --workspace backend",
    "dev:web": "npm run dev --workspace frontend",
    "build": "npm run build --workspace frontend",
    "start": "npm start --workspace backend",
    "test": "npm test --workspace backend && npm test --workspace frontend",
    "user:add": "npm run user:add --workspace backend --",
    "user:list": "npm run user:list --workspace backend",
    "user:remove": "npm run user:remove --workspace backend --",
    "archive:list": "npm run archive:list --workspace backend --",
    "archive:restore": "npm run archive:restore --workspace backend --",
    "archive:purge": "npm run archive:purge --workspace backend --",
    "check:live": "npm run check:live --workspace backend"
  },
  "engines": { "node": ">=20" },
  "devDependencies": { "concurrently": "^9.1.2" }
}
```

`backend/package.json`:
```json
{
  "name": "montra-launcher-backend",
  "version": "0.1.0",
  "private": true,
  "type": "commonjs",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js",
    "test": "node --test \"src/**/*.test.js\" \"test/**/*.test.js\" \"../shared/*.test.js\"",
    "user:add": "node scripts/user.js add",
    "user:list": "node scripts/user.js list",
    "user:remove": "node scripts/user.js remove",
    "archive:list": "node scripts/archive.js list",
    "archive:restore": "node scripts/archive.js restore",
    "archive:purge": "node scripts/archive.js purge",
    "check:live": "node scripts/check-live.js"
  },
  "engines": { "node": ">=20" },
  "dependencies": {
    "dotenv": "^16.4.7",
    "ethers": "^6.13.5",
    "express": "^4.21.2"
  }
}
```

`frontend/package.json`:
```json
{
  "name": "montra-launcher-frontend",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "test": "node --test \"src/**/*.test.js\""
  },
  "dependencies": {
    "@fontsource/inter": "^5.3.0",
    "@fontsource/jetbrains-mono": "^5.3.0",
    "framer-motion": "^13.1.1",
    "react": "^19.2.8",
    "react-dom": "^19.2.8",
    "react-icons": "^5.7.0"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "^6.0.4",
    "vite": "^8.1.5"
  },
  "optionalDependencies": {
    "@rolldown/binding-linux-x64-gnu": "1.1.5",
    "@rolldown/binding-win32-x64-msvc": "1.1.5",
    "lightningcss-linux-x64-gnu": "1.33.0",
    "lightningcss-win32-x64-msvc": "1.33.0"
  }
}
```

A frontend `src/` with no test files makes `node --test "src/**/*.test.js"` fail. Create `frontend/src/placeholder.test.js` (deleted in Task 20):
```js
import test from 'node:test';
test('frontend workspace runs its tests', () => {});
```

- [ ] **Step 2: Write the failing rebrand test**

`backend/test/rebrand.test.js`:
```js
'use strict';

// Every pons / Robinhood Chain reference must be gone from code and config.
// docs/ is exempt: it records where this port came from.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'docs', 'dist', 'data', 'logs', '.superpowers', '.playwright-mcp']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|xlsx)$/i;
const BANNED = [/\bpons\b/i, /ponsfamily/i, /pons[-_]?launcher/i, /robinhood/i, /rhbond/i, /\b4663\b/, /\bweth\b/i];

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(full);
    } else {
      yield full;
    }
  }
}

test('no pons / Robinhood Chain leftovers outside docs/', () => {
  const hits = [];
  for (const file of walk(ROOT)) {
    if (file === __filename || BINARY.test(file) || path.basename(file) === 'package-lock.json') continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (BANNED.some((re) => re.test(line))) hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('the guard itself catches a banned string', () => {
  assert.ok(BANNED.some((re) => re.test('the pons launcher')));
  assert.ok(!BANNED.some((re) => re.test('a responsive response')));
});
```

- [ ] **Step 3: Write `README.md` (short; Task 23 completes it)**

```markdown
# montra-launcher

Launch a token on **Montra** (montramarkets.xyz) on **Elysium** (chain 99901, gas in HYPE) with the creator's first buy inside the launch transaction, then buy, sell, fund and sweep from your own wallets.

Design: `docs/superpowers/specs/2026-11-27-montra-launcher-console-design.md`.

`DRY_RUN=true` is the default: nothing is broadcast until you turn it off.
```

- [ ] **Step 4: Install and run the tests**

Run: `npm install` at the root, then `npm test`.
Expected: the rebrand test PASSES. The repo has no banned strings yet; `README.md` mentions none. If it fails, fix the offending file, not the test.

Check the guard bites: temporarily add a line `// pons` to `README.md`, run `cd backend && npm test`, and expect FAIL naming `README.md:…`. Remove the line and re-run to PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json backend/package.json frontend/package.json frontend/src/placeholder.test.js backend/test/rebrand.test.js README.md
git commit -m "chore: scaffold montra-launcher workspaces and the rebrand guard"
```

---

### Task 2: Configuration

**Files:**
- Create: `backend/src/config.js`, `backend/src/config.test.js`, `backend/.env.example`

**Interfaces:**
- Produces: `require('./config')` → a frozen object:
  ```
  dryRun:boolean  port:number  host:string  chainId:number(99901)
  sendRpcUrl  readRpcUrl  montraApiUrl  montraRegistry:string
  keystorePassphrase:string|undefined  apiKey:string|undefined
  maxWallets:number(25)  firstBuyMaxSupplyPct:number(10)  defaultSlippageBps:number(100)
  sendPerMin:number(18)  sendGapMs:number(3100)  approvalsPerMin:number(9)  transfersPerMin:number(10)
  receiptPollMs:number(750)  receiptTimeoutMs:number(180000)
  dataDir  keystorePath  historyPath  usersPath  jobsDir:string  archiveMax:number(100)  adminUsers:string[]
  ```
  Also `loadConfig(env) → same shape` (pure, for tests) and `validateForBoot(cfg) → void`, which throws with a plain message.
- The copied modules (Task 3) read `keystorePassphrase`, `keystorePath`, `archiveMax`, `historyPath`, `usersPath`, `adminUsers` and `apiKey`. If `docs/research/copy-manifest.md` lists any other config key they read, add it here under the same name before Task 3.

- [ ] **Step 1: Write the failing tests**

`backend/src/config.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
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
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/config.test.js`
Expected: FAIL, `Cannot find module './config'`.

- [ ] **Step 3: Implement `backend/src/config.js`**

```js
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
    adminUsers: (env.ADMIN_USERS || '').split(',').map((s) => s.trim()).filter(Boolean),
  });
}

function validateForBoot(cfg) {
  if (cfg.chainId !== ELYSIUM_CHAIN_ID) throw new Error(`CHAIN_ID must be ${ELYSIUM_CHAIN_ID} (Elysium); got ${cfg.chainId}`);
  if (!cfg.dryRun && !cfg.keystorePassphrase) throw new Error('DRY_RUN=false needs KEYSTORE_PASSPHRASE');
  if (!cfg.dryRun && !cfg.apiKey) throw new Error('DRY_RUN=false needs API_KEY');
}

module.exports = loadConfig();
module.exports.loadConfig = loadConfig;
module.exports.validateForBoot = validateForBoot;
```

The exported default object is frozen, so attach `loadConfig` and `validateForBoot` without mutating it. Replace the last three lines with:
```js
const config = loadConfig();
module.exports = Object.freeze({ ...config, loadConfig, validateForBoot });
```
Then `Object.isFrozen(require('./config'))` holds, and `loadConfig` is still exported.

- [ ] **Step 4: Write `backend/.env.example`**

```
# Simulate everything and broadcast nothing until this is exactly "false".
DRY_RUN=true
PORT=3100
HOST=127.0.0.1
CHAIN_ID=99901
# The only send path. Montra's RPC carries only Montra's own transactions.
SEND_RPC_URL=https://rpc.montramarkets.xyz
# Optional separate read endpoint (defaults to SEND_RPC_URL).
READ_RPC_URL=
MONTRA_API_URL=https://api.montramarkets.xyz
MONTRA_REGISTRY=0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7
# Required to store any wallet. Lose it and the keys are gone.
KEYSTORE_PASSPHRASE=
# Required on every mutating route.
API_KEY=
MAX_WALLETS=25
FIRST_BUY_MAX_SUPPLY_PCT=10
DEFAULT_SLIPPAGE_BPS=100
SEND_PER_MIN=18
SEND_GAP_MS=3100
APPROVALS_PER_MIN=9
TRANSFERS_PER_MIN=10
RECEIPT_POLL_MS=750
RECEIPT_TIMEOUT_MS=180000
ADMIN_USERS=
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && npm test`
Expected: PASS (config + rebrand).

- [ ] **Step 6: Commit**

```bash
git add backend/src/config.js backend/src/config.test.js backend/.env.example
git commit -m "feat(config): Elysium/Montra config with safe defaults and boot validation"
```

---

### Task 3: Copy the chain-agnostic backend core

Follow `docs/research/copy-manifest.md` exactly for each file: copy, apply the listed trims and renames, and copy the listed tests with their listed edits.

**Files:**
- Create (copied): `backend/src/wallets/keystore.js` (+ its tests), `backend/src/users/users.js` (+ tests), `backend/src/middleware/auth.js` (+ tests), `backend/src/store/activity.js`, `backend/src/store/history.js` (+ tests), `backend/scripts/user.js`, `backend/scripts/archive.js`, plus any helper module the manifest says these require. The archive code lives where the manifest says.

**Interfaces:**
- Consumes: `config` from Task 2 (`keystorePassphrase`, `keystorePath`, `archiveMax`, `historyPath`, `usersPath`, `adminUsers`, `apiKey`).
- Produces:
  - **`keystoreFor(userId)`** → `{ list(), generate(count, { label, role }), importKeys(privateKeys, { label, role }), remove(id), archived(), ownedAddresses(), restore(id), purge(id), signer(id) → ethers.Wallet (unconnected), exportKey(id) → { address, privateKey }, exportAll(), devWallet() → { id, address, label, role, createdAt } (throws if none), bundleWallets() → [publicView], setRole(id, role), walletWithRole(role), walletsWithRole(role) }`, plus `adoptLegacy`, `archivePathFor`, `MAX_ARCHIVED`.
  - **Roles:** `ROLES = {'dev', 'bundle'}`, `SINGLETON_ROLES = {'dev'}`.
  - **`users`:** `{ enabled, create, list, remove, findByKey, isAdmin, slug }`.
  - **`auth`:** `{ identify, requireApiKey, requireAuthConfigured, DEFAULT_USER }`.
  - **`historyFor(userId)`** → `{ record(entry), list() }`.
  - **`activityFor(userId)`**, with the API named in the manifest.

- [ ] **Step 1: Copy each file listed in the manifest's checklist table for these modules**

For example, in Git Bash:
```bash
cp /d/projects/pons-launcher/backend/src/wallets/keystore.js backend/src/wallets/keystore.js
```
Do the same for every file in the manifest's table for keystore / archive / users / auth / activity / history / user.js / archive.js, and their test files.

**Never copy** `backend/data/`, `.env` or `*.keystore.json`.

- [ ] **Step 2: Apply the manifest's trims**

- In `keystore.js`, `ROLES` becomes exactly `new Set(['dev', 'bundle'])` and `SINGLETON_ROLES` exactly `new Set(['dev'])`.
- Delete the role comments and branches for every other role (`v2*`, `v3*`, `v4*`, `v5*`, `v6*`, `v7*`, `v8*`, `dist*`, `funder`, …) and every banned string.
- Comments that say ETH meaning gas become HYPE.
- Delete the test cases the manifest marks as covering removed roles.

- [ ] **Step 3: Run the copied tests**

Run: `cd backend && npm test`
Expected: PASS: config, rebrand, and all copied tests.

If a copied test fails because it expected a removed role, delete that case only when the manifest lists it as covering removed behaviour. Otherwise fix the trim.

- [ ] **Step 4: Prove keys never land in git**

Run: `git status --short` and `git check-ignore -v backend/data/wallets.keystore.json`.
Expected: the keystore path is ignored by `.gitignore` (`data/`, `*.keystore.json`), and no `data/` file is listed.

- [ ] **Step 5: Commit**

```bash
git add backend/src/wallets backend/src/users backend/src/middleware backend/src/store backend/scripts
git commit -m "feat(core): copy keystore, archive, users, auth and stores; roles trimmed to dev and bundle"
```

---

### Task 4: The JSON-RPC client, test fakes and the dry-run guard

**Files:**
- Create: `backend/src/rpc/client.js`, `backend/src/rpc/client.test.js`
- Create: `backend/src/send/dryrun.js`, `backend/src/send/dryrun.test.js`
- Create: `backend/test/helpers/fakeRpc.js`, `backend/test/helpers/clock.js`, `backend/test/helpers/fakeFetch.js`

**Interfaces:**
- Produces:
  - **`createRpc({ url, fetchImpl = fetch, sleep, maxReadRetries = 5, allowSend = true, timeoutMs = 15000 })`** → `{ url, call(method, params) → result, batch([{ method, params }]) → [{ result } | { error: RpcError }] }`.
    - Reads retry on rate limits: HTTP 429, or `-32005` with `data.montra` in `limit | busy | nodes | budget`, waiting `retryAfter` seconds when given.
    - `eth_sendRawTransaction` is never retried here.
    - `allowSend: false` makes every send/sign method throw before any network call.
  - **`RpcError`** with `{ code, message, data }`, where `data` is the JSON-RPC error's `data` (an object or a hex string).
  - **`SEND_METHODS`**: a Set.
  - **`guardSends(rpc, { dryRun })`** → the same shape. In dry run every `SEND_METHODS` call rejects with `DryRunError`.
  - **Test helpers:**
    - `fakeRpc(handlers)` → `{ call, batch, calls }`, where `handlers[method](params)` returns a result or throws;
    - `fakeClock(start)` → `{ now, sleep }`, where `sleep` advances `now` instantly;
    - `fakeFetch(routes)`.

- [ ] **Step 1: Write the test helpers**

`backend/test/helpers/fakeRpc.js`:
```js
'use strict';
const { RpcError } = require('../../src/rpc/client');

// handlers: { [method]: (params, callIndex) => result | throws }
function fakeRpc(handlers = {}) {
  const calls = [];
  async function call(method, params = []) {
    calls.push({ method, params });
    const h = handlers[method];
    if (!h) throw new RpcError({ code: -32601, message: `fakeRpc: no handler for ${method}` });
    return h(params, calls.length - 1);
  }
  async function batch(requests) {
    const out = [];
    for (const r of requests) {
      try { out.push({ result: await call(r.method, r.params) }); } catch (error) { out.push({ error }); }
    }
    return out;
  }
  return { url: 'fake://rpc', call, batch, calls };
}

module.exports = { fakeRpc };
```

`backend/test/helpers/clock.js`:
```js
'use strict';
function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, sleep: async (ms) => { t += Math.max(0, ms); }, advance: (ms) => { t += ms; } };
}
module.exports = { fakeClock };
```

`backend/test/helpers/fakeFetch.js`:
```js
'use strict';
// routes: array of (url, init) => { status, headers?, json?, text? } | undefined (falls through)
function fakeFetch(routes) {
  const seen = [];
  async function fetchImpl(url, init = {}) {
    seen.push({ url: String(url), init });
    for (const r of routes) {
      const out = r(String(url), init);
      if (out) {
        const headers = new Map(Object.entries(out.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
        return {
          status: out.status ?? 200,
          ok: (out.status ?? 200) < 400,
          headers: { get: (k) => headers.get(k.toLowerCase()) ?? null },
          json: async () => out.json,
          text: async () => out.text ?? JSON.stringify(out.json),
        };
      }
    }
    throw new Error(`fakeFetch: no route for ${url}`);
  }
  fetchImpl.seen = seen;
  return fetchImpl;
}
module.exports = { fakeFetch };
```

- [ ] **Step 2: Write the failing client tests**

`backend/src/rpc/client.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRpc, RpcError, SEND_METHODS } = require('./client');
const { fakeFetch } = require('../../test/helpers/fakeFetch');
const { fakeClock } = require('../../test/helpers/clock');

const rpcOk = (result) => (url, init) => {
  const body = JSON.parse(init.body);
  return { json: Array.isArray(body) ? body.map((b) => ({ jsonrpc: '2.0', id: b.id, result })) : { jsonrpc: '2.0', id: body.id, result } };
};

test('call posts JSON-RPC and returns the result', async () => {
  const f = fakeFetch([rpcOk('0x1')]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f });
  assert.equal(await rpc.call('eth_chainId'), '0x1');
  const body = JSON.parse(f.seen[0].init.body);
  assert.equal(body.method, 'eth_chainId');
  assert.equal(f.seen[0].init.method, 'POST');
});

test('a JSON-RPC error becomes RpcError with code and data', async () => {
  const f = fakeFetch([() => ({ json: { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'limited', data: { montra: 'busy', retryAfter: 3 } } } })]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, maxReadRetries: 0 });
  await assert.rejects(rpc.call('eth_getBalance', ['0x0', 'latest']), (e) => e instanceof RpcError && e.code === -32005 && e.data.montra === 'busy');
});

test('reads retry on 429 and on a Montra rate-limit refusal, waiting retryAfter', async () => {
  const clock = fakeClock();
  let n = 0;
  const f = fakeFetch([(url, init) => {
    n += 1;
    if (n === 1) return { status: 429, headers: { 'retry-after': '2' }, json: {} };
    if (n === 2) return { json: { jsonrpc: '2.0', id: 2, error: { code: -32005, message: 'x', data: { montra: 'limit', retryAfter: 4 } } } };
    return rpcOk('0xabc')(url, init);
  }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, sleep: clock.sleep });
  const t0 = clock.now();
  assert.equal(await rpc.call('eth_blockNumber'), '0xabc');
  assert.equal(n, 3);
  assert.ok(clock.now() - t0 >= 6000);
});

test('eth_sendRawTransaction is never retried by the client', async () => {
  let n = 0;
  const f = fakeFetch([() => { n += 1; return { status: 429, json: {} }; }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, sleep: async () => {} });
  await assert.rejects(rpc.call('eth_sendRawTransaction', ['0x00']));
  assert.equal(n, 1);
});

test('a read-only client refuses send and sign methods before any network call', async () => {
  const f = fakeFetch([rpcOk('0x')]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, allowSend: false });
  for (const m of SEND_METHODS) await assert.rejects(rpc.call(m, []), /read-only/);
  assert.equal(f.seen.length, 0);
});

test('batch returns per-request results and errors in order', async () => {
  const f = fakeFetch([(url, init) => {
    const body = JSON.parse(init.body);
    return { json: body.map((b, i) => (i === 1 ? { jsonrpc: '2.0', id: b.id, error: { code: -1, message: 'no' } } : { jsonrpc: '2.0', id: b.id, result: `r${i}` })) };
  }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f });
  const out = await rpc.batch([{ method: 'a', params: [] }, { method: 'b', params: [] }, { method: 'c', params: [] }]);
  assert.equal(out[0].result, 'r0');
  assert.ok(out[1].error instanceof RpcError);
  assert.equal(out[2].result, 'r2');
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `cd backend && node --test src/rpc/client.test.js`
Expected: FAIL, `Cannot find module './client'`.

- [ ] **Step 4: Implement `backend/src/rpc/client.js`**

```js
'use strict';

// A thin JSON-RPC client over fetch. Not ethers' provider: Montra's refusals
// carry structured data (data.montra, retryAfter, next, need) that the send
// layer must see unchanged, and ethers' provider would also try to fill fee
// fields we set ourselves.

const SEND_METHODS = new Set([
  'eth_sendRawTransaction', 'eth_sendTransaction', 'eth_sign', 'eth_signTransaction',
  'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4', 'personal_sign',
]);
const RATE_LIMIT_CODES = new Set(['limit', 'busy', 'nodes', 'budget']);

class RpcError extends Error {
  constructor({ code, message, data } = {}) {
    super(message || `RPC error ${code}`);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRateLimit(err) {
  if (!(err instanceof RpcError)) return false;
  if (err.code === 429) return true;
  return err.code === -32005 && err.data && typeof err.data === 'object' && RATE_LIMIT_CODES.has(err.data.montra);
}

function backoffMs(err, attempt) {
  const ra = err.data && typeof err.data === 'object' ? Number(err.data.retryAfter) : NaN;
  if (Number.isFinite(ra) && ra > 0) return ra * 1000;
  return Math.min(30_000, 1000 * 2 ** attempt);
}

function createRpc({ url, fetchImpl = globalThis.fetch, sleep = defaultSleep, maxReadRetries = 5, allowSend = true, timeoutMs = 15_000 } = {}) {
  if (!url) throw new Error('createRpc needs a url');
  let nextId = 0;

  async function post(body) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      throw new RpcError({ code: 429, message: 'rate limited (HTTP 429)', data: { retryAfter: Number.isFinite(ra) && ra > 0 ? ra : undefined } });
    }
    if (!res.ok) throw new RpcError({ code: res.status, message: `HTTP ${res.status} from RPC` });
    return res.json();
  }

  function refuseSends(method) {
    if (!allowSend && SEND_METHODS.has(method)) throw new Error(`${method} refused: this RPC client is read-only`);
  }

  async function call(method, params = []) {
    refuseSends(method);
    for (let attempt = 0; ; attempt++) {
      try {
        const out = await post({ jsonrpc: '2.0', id: ++nextId, method, params });
        if (out.error) throw new RpcError(out.error);
        return out.result;
      } catch (err) {
        const retry = !SEND_METHODS.has(method) && isRateLimit(err) && attempt < maxReadRetries;
        if (!retry) throw err;
        await sleep(backoffMs(err, attempt));
      }
    }
  }

  async function batch(requests) {
    if (!requests.length) return [];
    requests.forEach((r) => refuseSends(r.method));
    for (let attempt = 0; ; attempt++) {
      try {
        const body = requests.map((r) => ({ jsonrpc: '2.0', id: ++nextId, method: r.method, params: r.params || [] }));
        const out = await post(body);
        const byId = new Map((Array.isArray(out) ? out : [out]).map((o) => [o.id, o]));
        return body.map((b) => {
          const o = byId.get(b.id);
          if (!o) return { error: new RpcError({ code: -32603, message: 'missing batch response' }) };
          return o.error ? { error: new RpcError(o.error) } : { result: o.result };
        });
      } catch (err) {
        if (!isRateLimit(err) || attempt >= maxReadRetries) throw err;
        await sleep(backoffMs(err, attempt));
      }
    }
  }

  return { url, call, batch };
}

module.exports = { createRpc, RpcError, SEND_METHODS, isRateLimit };
```

- [ ] **Step 5: Run the client tests to verify they pass**

Run: `cd backend && node --test src/rpc/client.test.js`
Expected: PASS.

- [ ] **Step 6: Write the failing dry-run guard test**

`backend/src/send/dryrun.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { guardSends, DryRunError } = require('./dryrun');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

test('in dry run no send method reaches the RPC', async () => {
  const inner = fakeRpc({ eth_sendRawTransaction: () => '0xhash', eth_chainId: () => '0x1863d' });
  const rpc = guardSends(inner, { dryRun: true });
  await assert.rejects(rpc.call('eth_sendRawTransaction', ['0x02']), (e) => e instanceof DryRunError);
  assert.equal(await rpc.call('eth_chainId'), '0x1863d');
  assert.deepEqual(inner.calls.map((c) => c.method), ['eth_chainId']);
  const out = await rpc.batch([{ method: 'eth_sendRawTransaction', params: ['0x02'] }, { method: 'eth_chainId', params: [] }]);
  assert.ok(out[0].error instanceof DryRunError);
  assert.equal(out[1].result, '0x1863d');
});

test('live mode passes sends through', async () => {
  const inner = fakeRpc({ eth_sendRawTransaction: () => '0xhash' });
  const rpc = guardSends(inner, { dryRun: false });
  assert.equal(await rpc.call('eth_sendRawTransaction', ['0x02']), '0xhash');
});
```

- [ ] **Step 7: Run it to verify it fails, then implement `backend/src/send/dryrun.js`**

Run: `cd backend && node --test src/send/dryrun.test.js`. Expected: FAIL (module missing).

```js
'use strict';
const { SEND_METHODS } = require('../rpc/client');

class DryRunError extends Error {
  constructor(method) {
    super(`DRY_RUN: ${method} was not sent`);
    this.name = 'DryRunError';
    this.method = method;
  }
}

// Wraps an RPC so that, in dry run, nothing that signs or broadcasts can
// reach the network. The sender also short-circuits in dry run; this is the
// second fence, and the one the guard test proves.
function guardSends(rpc, { dryRun }) {
  if (!dryRun) return rpc;
  return {
    url: rpc.url,
    call(method, params) {
      if (SEND_METHODS.has(method)) return Promise.reject(new DryRunError(method));
      return rpc.call(method, params);
    },
    async batch(requests) {
      const passthrough = requests.filter((r) => !SEND_METHODS.has(r.method));
      const results = passthrough.length ? await rpc.batch(passthrough) : [];
      let i = 0;
      return requests.map((r) => (SEND_METHODS.has(r.method) ? { error: new DryRunError(r.method) } : results[i++]));
    },
  };
}

module.exports = { guardSends, DryRunError };
```

- [ ] **Step 8: Run the backend tests to verify they pass**

Run: `cd backend && npm test`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add backend/src/rpc backend/src/send/dryrun.js backend/src/send/dryrun.test.js backend/test/helpers
git commit -m "feat(rpc): JSON-RPC client with read backoff, read-only mode and the dry-run guard"
```

---

### Task 5: Fee fields and the global send scheduler

**Files:**
- Create: `backend/src/send/fees.js`, `backend/src/send/fees.test.js`
- Create: `backend/src/send/scheduler.js`, `backend/src/send/scheduler.test.js`

**Interfaces:**
- Consumes: `rpc.call` from Task 4.
- Produces:
  - **`feeFieldsFromBase(baseFeePerGas, chainId = 99901)`** → `{ type: 2, chainId, maxPriorityFeePerGas: 0n, maxFeePerGas: bigint }`.
  - **`feeFields(rpc, chainId)`** → the same, from `eth_getBlockByNumber('latest', false).baseFeePerGas`.
  - **`raiseTo(fields, need)`** → fields with `maxFeePerGas = max(current, need)`.
  - **`createScheduler({ perMin = 18, gapMs = 3100, approvalsPerMin = 9, transfersPerMin = 10, now, sleep })`** → `{ acquire(kind = 'trade', priority = 1) → Promise<void>, sentLog() → [{ at, kind }] }`.
    - `kind` is one of `'launch' | 'trade' | 'approval' | 'transfer'`.
    - Priority 0 is served before 1.
    - Every attempt, retries included, must `acquire`.

- [ ] **Step 1: Write the failing fee tests**

`backend/src/send/fees.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { feeFieldsFromBase, feeFields, raiseTo } = require('./fees');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

test('type 2, tip exactly 0, cap at twice the base fee', () => {
  const f = feeFieldsFromBase('0x1dcd6500'); // 0.5 gwei
  assert.deepEqual(f, { type: 2, chainId: 99901, maxPriorityFeePerGas: 0n, maxFeePerGas: 1_000_000_000n });
});

test('the cap never falls below 1.1x base (rounded up)', () => {
  assert.equal(feeFieldsFromBase(0n).maxFeePerGas, 0n);
  assert.equal(feeFieldsFromBase(1n).maxFeePerGas, 2n);
  assert.equal(feeFieldsFromBase(10n).maxFeePerGas, 20n);
});

test('feeFields reads the latest block base fee', async () => {
  const rpc = fakeRpc({ eth_getBlockByNumber: ([tag, full]) => { assert.equal(tag, 'latest'); assert.equal(full, false); return { baseFeePerGas: '0x3b9aca00' }; } });
  const f = await feeFields(rpc);
  assert.equal(f.maxFeePerGas, 2_000_000_000n);
  assert.equal(f.maxPriorityFeePerGas, 0n);
});

test('a block without baseFeePerGas is an error, never a silent legacy price', async () => {
  const rpc = fakeRpc({ eth_getBlockByNumber: () => ({}) });
  await assert.rejects(feeFields(rpc), /baseFeePerGas/);
});

test('raiseTo only ever raises', () => {
  const f = feeFieldsFromBase(10n);
  assert.equal(raiseTo(f, 50n).maxFeePerGas, 50n);
  assert.equal(raiseTo(f, 5n).maxFeePerGas, 20n);
  assert.equal(raiseTo(f, '0x40').maxFeePerGas, 64n);
});
```

- [ ] **Step 2: Run them to verify they fail, then implement `backend/src/send/fees.js`**

Run: `cd backend && node --test src/send/fees.test.js`. Expected: FAIL (module missing).

```js
'use strict';

// Elysium charges tips in full, and ethers v6 falls back to a 1 gwei tip when
// eth_maxPriorityFeePerGas fails, which about triples a transaction's cost.
// So every transaction gets these fields from us, complete, before signing.

const ELYSIUM = 99901;

function feeFieldsFromBase(baseFeePerGas, chainId = ELYSIUM) {
  const base = BigInt(baseFeePerGas);
  const floor = (base * 11n + 9n) / 10n; // ceil(1.1 × base)
  const doubled = base * 2n;
  return { type: 2, chainId, maxPriorityFeePerGas: 0n, maxFeePerGas: doubled > floor ? doubled : floor };
}

async function feeFields(rpc, chainId = ELYSIUM) {
  const block = await rpc.call('eth_getBlockByNumber', ['latest', false]);
  if (!block || block.baseFeePerGas === undefined || block.baseFeePerGas === null) {
    throw new Error('latest block has no baseFeePerGas; refusing to fall back to a legacy gas price');
  }
  return feeFieldsFromBase(block.baseFeePerGas, chainId);
}

function raiseTo(fields, need) {
  const n = BigInt(need);
  return n > fields.maxFeePerGas ? { ...fields, maxFeePerGas: n } : fields;
}

module.exports = { feeFieldsFromBase, feeFields, raiseTo };
```

Run the fee tests again. Expected: PASS.

- [ ] **Step 3: Write the failing scheduler tests**

`backend/src/send/scheduler.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('./scheduler');
const { fakeClock } = require('../../test/helpers/clock');

async function drain(s, kinds) {
  await Promise.all(kinds.map(([kind, prio]) => s.acquire(kind, prio)));
  return s.sentLog();
}

test('sends are at least gapMs apart', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ now: c.now, sleep: c.sleep });
  const log = await drain(s, [['trade'], ['trade'], ['trade']]);
  assert.deepEqual(log.map((e) => e.at), [0, 3100, 6200]);
});

test('no more than perMin sends in any rolling minute', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ perMin: 18, gapMs: 1, now: c.now, sleep: c.sleep });
  const log = await drain(s, Array.from({ length: 19 }, () => ['trade']));
  assert.equal(log.length, 19);
  assert.ok(log[18].at - log[0].at >= 60_000, `19th at ${log[18].at}`);
  for (let i = 18; i < log.length; i++) assert.ok(log[i].at - log[i - 18].at >= 60_000);
});

test('approvals are capped at approvalsPerMin, trades are not held back by them', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ perMin: 18, gapMs: 1, approvalsPerMin: 9, now: c.now, sleep: c.sleep });
  const log = await drain(s, [...Array.from({ length: 10 }, () => ['approval']), ['trade']]);
  const approvals = log.filter((e) => e.kind === 'approval');
  assert.ok(approvals[9].at - approvals[0].at >= 60_000);
  const trade = log.find((e) => e.kind === 'trade');
  assert.ok(trade.at < 60_000, 'the trade went out before the 10th approval');
});

test('plain transfers are capped at transfersPerMin', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ perMin: 18, gapMs: 1, transfersPerMin: 10, now: c.now, sleep: c.sleep });
  const log = await drain(s, Array.from({ length: 11 }, () => ['transfer']));
  assert.ok(log[10].at - log[0].at >= 60_000);
});

test('priority 0 is served before queued priority 1', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ gapMs: 1000, now: c.now, sleep: c.sleep });
  const order = [];
  const p = [
    s.acquire('transfer', 1).then(() => order.push('t1')),
    s.acquire('transfer', 1).then(() => order.push('t2')),
    s.acquire('trade', 0).then(() => order.push('buy')),
  ];
  await Promise.all(p);
  assert.deepEqual(order, ['t1', 'buy', 't2']);
});
```

The first transfer is granted at once (t = 0), before the buy is queued. The buy then outranks `t2`.

- [ ] **Step 4: Run them to verify they fail, then implement `backend/src/send/scheduler.js`**

Run: `cd backend && node --test src/send/scheduler.test.js`. Expected: FAIL (module missing).

```js
'use strict';

// One scheduler per process. Every send attempt, retries included, from every
// job and user, takes a slot here first. The Montra RPC allows 20 sends a
// minute per connection, 10 approvals a minute per connection, and a shared
// 40-a-minute lane for plain transfers across all its users; the defaults sit
// under each (docs 2190-2215).

const WINDOW_MS = 60_000;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createScheduler({ perMin = 18, gapMs = 3100, approvalsPerMin = 9, transfersPerMin = 10, now = Date.now, sleep = defaultSleep } = {}) {
  const sent = []; // { at, kind }, oldest first
  const queue = []; // { kind, priority, seq, resolve }
  let seq = 0;
  let pumping = false;

  function capFor(kind) {
    if (kind === 'approval') return approvalsPerMin;
    if (kind === 'transfer') return transfersPerMin;
    return Infinity;
  }

  function prune(t) {
    while (sent.length && t - sent[0].at >= WINDOW_MS) sent.shift();
  }

  function earliest(kind, t) {
    let at = t;
    const last = sent[sent.length - 1];
    if (last) at = Math.max(at, last.at + gapMs);
    if (sent.length >= perMin) at = Math.max(at, sent[sent.length - perMin].at + WINDOW_MS);
    const cap = capFor(kind);
    if (cap !== Infinity) {
      const same = sent.filter((s) => s.kind === kind);
      if (same.length >= cap) at = Math.max(at, same[same.length - cap].at + WINDOW_MS);
    }
    return at;
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const t = now();
        prune(t);
        let best = null;
        for (const item of queue) {
          const at = earliest(item.kind, t);
          if (!best || at < best.at || (at === best.at && (item.priority < best.item.priority || (item.priority === best.item.priority && item.seq < best.item.seq)))) {
            best = { item, at };
          }
        }
        if (best.at > t) {
          await sleep(best.at - t);
          continue;
        }
        queue.splice(queue.indexOf(best.item), 1);
        sent.push({ at: t, kind: best.item.kind });
        best.item.resolve();
      }
    } finally {
      pumping = false;
    }
  }

  function acquire(kind = 'trade', priority = 1) {
    return new Promise((resolve) => {
      queue.push({ kind, priority, seq: seq++, resolve });
      pump();
    });
  }

  return { acquire, sentLog: () => sent.map((s) => ({ ...s })) };
}

module.exports = { createScheduler };
```

`prune` drops entries older than 60 s, so `sentLog()` shows only the last minute in live use. The tests read it as they go: each test's whole run stays within the pruning horizon except the rolling-minute assertions, which compare entries still present when each was recorded. If `prune` makes the rolling-minute tests flaky, keep a separate unpruned `history` array for `sentLog()` and prune only the working `sent` array.

Run the scheduler tests again. Expected: PASS.

- [ ] **Step 5: Run all backend tests**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/send/fees.js backend/src/send/fees.test.js backend/src/send/scheduler.js backend/src/send/scheduler.test.js
git commit -m "feat(send): Elysium type-2 fee fields and the global send scheduler"
```

---

### Task 6: Montra ABIs and error decoding

**Files:**
- Create: `backend/src/montra/abis.json`, copied byte for byte from `docs/montra/abis.json`
- Create: `backend/src/montra/abi.js`, `backend/src/montra/abi.test.js`
- Create: `backend/src/montra/errors.js`, `backend/src/montra/errors.test.js`

**Interfaces:**
- Produces:
  - **`abi.js`** exports ethers `Interface`s: `REGISTRY`, `FACTORY`, `LENS`, `ROUTER`, `HOOK`, `QUOTE_REGISTRY`, `POOL_MANAGER`, `SPLITTER`, `ERC20`, and `ALL_ERRORS` (one Interface holding every custom error in `abis.json`, de-duplicated by selector). Also `HYPE = ZeroAddress` and `HOLDERS = '0x0000000000000000000000000000000000000001'`.
  - **`errors.js`** exports:
    - `explainRefusal(err)` → `{ action, code, retryAfterSec?, next?, need?, revert?, message }`, where `action` is one of `'wait' | 'use-next' | 'never-resend' | 'resign-next' | 'reconcile' | 'raise-fee' | 'funds' | 'permanent' | 'barred' | 'revert' | 'unknown'`;
    - `decodeRevert(data)` → `{ name, args, selector, message } | null`;
    - `MESSAGES`, a map from error name to an operator sentence.

- [ ] **Step 1: Copy the ABIs**

```bash
cp docs/montra/abis.json backend/src/montra/abis.json
```

Read `docs/research/implementation-facts.md` §1 for which top-level keys of `abis.json` hold each contract's ABI: the factory, lens, router, hook, quote registry, pool manager, registry and fee splitter.

- [ ] **Step 2: Write the failing ABI tests**

`backend/src/montra/abi.test.js`. Use the selectors from `implementation-facts.md` §1. These four are already confirmed by the research:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const abi = require('./abi');

test('launch and swap selectors match the live contracts', () => {
  assert.equal(abi.FACTORY.getFunction('launch').selector, '0x579ba2d5');
  assert.equal(abi.ROUTER.getFunction('swapExactIn').selector, '0x9bfaf204');
});

test('the router errors the send layer handles are decodable', () => {
  assert.equal(abi.ALL_ERRORS.getError('PoolNotInitialized').selector, '0x486aa307');
  assert.equal(abi.ALL_ERRORS.getError('TooLittleReceived').selector, '0x4e86d23a');
  assert.equal(abi.ALL_ERRORS.getError('Expired').selector, '0xf80dbaea');
});

test('every interface the console needs has its functions', () => {
  for (const [iface, fns] of [
    [abi.REGISTRY, ['get', 'isKnownHook', 'hooks']],
    [abi.FACTORY, ['launch', 'launchEnabled', 'launchFee', 'configCount', 'getConfig', 'getModuleSet', 'predictTokenAddress', 'predictSplitterAddress']],
    [abi.LENS, ['tokenView']],
    [abi.ROUTER, ['swapExactIn']],
    [abi.QUOTE_REGISTRY, ['isEnabled']],
    [abi.ERC20, ['balanceOf', 'allowance', 'approve', 'transfer', 'decimals', 'symbol']],
  ]) for (const fn of fns) assert.ok(iface.getFunction(fn), `missing ${fn}`);
  assert.ok(abi.FACTORY.getEvent('TokenLaunched'));
  assert.ok(abi.POOL_MANAGER.getEvent('Initialize'));
});
```

Add one assertion per extra selector listed in `implementation-facts.md` §1: every factory launch error, `FirstBuySlippage`, `IncorrectValue`, and the hook's anti-snipe read functions.

- [ ] **Step 3: Run it to verify it fails, then implement `backend/src/montra/abi.js`**

Run: `cd backend && node --test src/montra/abi.test.js`. Expected: FAIL (module missing).

```js
'use strict';
const { Interface, ZeroAddress } = require('ethers');
const abis = require('./abis.json');

// abis.json is { from, contracts: { <ContractName>: [fragments…] } }.
// Contract names: LaunchpadRegistry, LaunchFactory, LaunchHook, LaunchToken,
// LaunchLens, LaunchRouter, QuoteRegistry, FeeSplitter, PoolManager, … (see
// docs/research/implementation-facts.md §1).
function iface(key) {
  const fragments = abis.contracts && abis.contracts[key];
  if (!Array.isArray(fragments)) throw new Error(`abis.json has no ABI for "${key}"`);
  return new Interface(fragments);
}

const REGISTRY = iface('LaunchpadRegistry');
const FACTORY = iface('LaunchFactory');
const LENS = iface('LaunchLens');
const ROUTER = iface('LaunchRouter');
const HOOK = iface('LaunchHook');
const TOKEN = iface('LaunchToken');
const QUOTE_REGISTRY = iface('QuoteRegistry');
const POOL_MANAGER = iface('PoolManager');
const SPLITTER = iface('FeeSplitter');

const ERC20 = new Interface([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
  'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
]);

function allErrors() {
  const seen = new Map();
  for (const fragments of Object.values(abis.contracts)) {
    for (const f of fragments || []) {
      if (f.type !== 'error') continue;
      const sig = `${f.name}(${(f.inputs || []).map((i) => i.type).join(',')})`;
      if (!seen.has(sig)) seen.set(sig, f);
    }
  }
  for (const f of ERC20.fragments.filter((x) => x.type === 'error')) seen.set(f.format('sighash'), JSON.parse(f.format('json')));
  return new Interface([...seen.values()]);
}

module.exports = {
  REGISTRY, FACTORY, LENS, ROUTER, HOOK, TOKEN, QUOTE_REGISTRY, POOL_MANAGER, SPLITTER, ERC20,
  ALL_ERRORS: allErrors(),
  HYPE: ZeroAddress,
  HOLDERS: '0x0000000000000000000000000000000000000001',
};
```

Error inputs with tuple types need `format('sighash')`-correct signatures. If de-duplication by the hand-built `sig` mis-handles tuples, de-duplicate on `ethers.ErrorFragment.from(f).selector` instead. `PoolNotInitialized` is a PoolManager error, which LaunchRouter passes through, and `FirstBuySlippage` is the factory's. Both are found because `ALL_ERRORS` spans every contract.

Run the ABI tests again. Expected: PASS.

- [ ] **Step 4: Write the failing error-decoding tests**

`backend/src/montra/errors.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { explainRefusal, decodeRevert } = require('./errors');
const { RpcError } = require('../rpc/client');
const { ALL_ERRORS } = require('./abi');

const refusal = (data) => new RpcError({ code: -32005, message: 'refused', data });

test('rate and capacity refusals wait retryAfter seconds', () => {
  for (const montra of ['limit', 'busy', 'nodes', 'in-flight', 'budget', 'paused']) {
    const r = explainRefusal(refusal({ montra, retryAfter: 7 }));
    assert.equal(r.action, 'wait', montra);
    assert.equal(r.retryAfterSec, 7);
  }
  assert.equal(explainRefusal(refusal({ montra: 'busy' })).retryAfterSec, 5);
  assert.equal(explainRefusal(new RpcError({ code: 429, data: { retryAfter: 3 } })).action, 'wait');
});

test('nonce refusals', () => {
  assert.deepEqual(pick(explainRefusal(refusal({ montra: 'nonce-low', next: 12 }))), { action: 'use-next', next: 12 });
  assert.deepEqual(pick(explainRefusal(refusal({ montra: 'nonce-high', next: '0x0c' }))), { action: 'use-next', next: 12 });
  assert.equal(explainRefusal(refusal({ montra: 'nonce-pending' })).action, 'never-resend');
  assert.deepEqual(pick(explainRefusal(refusal({ montra: 'nonce-blocked', next: 4 }))), { action: 'resign-next', next: 4 });
});

test('not-posted means reconcile before anything else', () => {
  assert.equal(explainRefusal(refusal({ montra: 'not-posted' })).action, 'reconcile');
});

test('fee-low carries the fee needed', () => {
  const r = explainRefusal(refusal({ montra: 'fee-low', need: '0x77359400' }));
  assert.equal(r.action, 'raise-fee');
  assert.equal(r.need, 2_000_000_000n);
});

test('funds, permanent and barred', () => {
  assert.equal(explainRefusal(refusal({ montra: 'funds' })).action, 'funds');
  for (const montra of ['scope', 'invalid', 'contract-sender', 'guard', 'gas-limit', 'gas-low']) assert.equal(explainRefusal(refusal({ montra })).action, 'permanent');
  assert.match(explainRefusal(refusal({ montra: 'gas-low' })).message, /gas limit/i);
  assert.equal(explainRefusal(refusal({ montra: 'barred' })).action, 'barred');
});

test('a simulated revert is decoded by selector', () => {
  const data = ALL_ERRORS.encodeErrorResult('TooLittleReceived', ALL_ERRORS.getError('TooLittleReceived').inputs.map(defaultFor));
  const r = explainRefusal(new RpcError({ code: 3, message: 'execution reverted', data }));
  assert.equal(r.action, 'revert');
  assert.equal(r.revert.name, 'TooLittleReceived');
  assert.match(r.message, /minimum/i);
  assert.equal(decodeRevert('0xdeadbeef'), null);
});

function pick({ action, next }) { return { action, next }; }
function defaultFor(input) {
  if (input.type.startsWith('uint') || input.type.startsWith('int')) return 1n;
  if (input.type === 'address') return '0x0000000000000000000000000000000000000001';
  if (input.type === 'bool') return true;
  if (input.type.startsWith('bytes')) return '0x' + '00'.repeat(Number(input.type.slice(5)) || 0);
  return '';
}
```

If `implementation-facts.md` §5 shows the refusal's revert data nested differently (for example `data.data` holding the hex, alongside `data.montra: 'revert'`), add a case for that exact shape to this test and handle it in `explainRefusal`.

- [ ] **Step 5: Run them to verify they fail, then implement `backend/src/montra/errors.js`**

Run: `cd backend && node --test src/montra/errors.test.js`. Expected: FAIL (module missing).

```js
'use strict';
const { ALL_ERRORS } = require('./abi');

// Montra RPC refusals (docs 2220-2239) → what the sender does next.
// 'all-low-minute' is a scope of 'limit', not a code of its own (facts §5).
const WAIT = new Set(['limit', 'busy', 'nodes', 'in-flight', 'budget', 'paused']);
const PERMANENT = new Set(['scope', 'invalid', 'contract-sender', 'guard', 'gas-limit', 'gas-low']);

const MESSAGES = {
  TooLittleReceived: 'The price moved past your minimum output; re-quote and try again.',
  Expired: 'The trade deadline passed before it could run; re-sign it.',
  PoolNotInitialized: 'The pool is not visible on chain yet; wait for the launch to land.',
  IncorrectValue: 'The HYPE sent does not match the amount; this is a console bug.',
  FailedDeployment: 'This launch (same salt) already exists; it was sent before.',
  InvalidFeeRecipient: 'A fee recipient is not allowed (zero address or a system contract).',
  InvalidRecipients: 'The fee split is not valid (zero address, duplicate, or shares not summing to 10,000).',
  LaunchesPaused: 'Montra has paused launches.',
  QuoteNotEnabled: 'That quote asset is not enabled on Montra.',
  FirstBuySlippage: 'The first buy would get less than its minimum.',
  ERC20InsufficientAllowance: 'The token allowance is too low; approve first.',
  ERC20InsufficientBalance: 'The wallet does not hold enough of that token.',
};

function toBigIntish(v) {
  if (v === undefined || v === null || v === '') return undefined;
  return BigInt(v);
}

function hexFrom(data) {
  if (typeof data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data)) return data;
  if (data && typeof data === 'object') {
    for (const k of ['data', 'revert', 'error']) if (typeof data[k] === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data[k])) return data[k];
  }
  return null;
}

function decodeRevert(data) {
  const hex = hexFrom(data);
  if (!hex) return null;
  try {
    const parsed = ALL_ERRORS.parseError(hex);
    if (!parsed) return null;
    return { name: parsed.name, args: parsed.args, selector: parsed.selector, message: MESSAGES[parsed.name] || `Reverted: ${parsed.name}` };
  } catch {
    return null;
  }
}

function explainRefusal(err) {
  const data = err && err.data;
  const d = data && typeof data === 'object' ? data : {};
  const code = d.montra;
  if (err && err.code === 429) return { action: 'wait', code: 'http-429', retryAfterSec: Number(d.retryAfter) || 2, message: 'The RPC is rate-limiting this server.' };
  if (WAIT.has(code)) return { action: 'wait', code, retryAfterSec: Number(d.retryAfter) || 5, message: `Montra RPC is holding sends (${code}).` };
  switch (code) {
    case 'nonce-low':
    case 'nonce-high':
      return { action: 'use-next', code, next: Number(toBigIntish(d.next)), message: `Nonce out of line (${code}).` };
    case 'nonce-pending':
      return { action: 'never-resend', code, message: 'A transaction at this nonce is already pending; it must not be resent.' };
    case 'nonce-blocked':
      return { action: 'resign-next', code, next: Number(toBigIntish(d.next)), message: 'An earlier send was dropped; re-signing at the next nonce.' };
    case 'not-posted':
      return { action: 'reconcile', code, message: 'Montra could not confirm posting; checking whether it landed before resending.' };
    case 'fee-low':
      return { action: 'raise-fee', code, need: toBigIntish(d.need), message: 'Fee cap too low; raising it.' };
    case 'funds':
      return { action: 'funds', code, message: 'The wallet cannot pay for this transaction; top it up.' };
    case 'barred':
      return { action: 'barred', code, message: 'Montra barred this account for an hour after repeated drops.' };
    case 'gas-limit':
    case 'gas-low':
      return { action: 'permanent', code, message: `Montra refused the gas limit (${code}); fix the gas limit for this transaction.` };
    default:
      if (PERMANENT.has(code)) return { action: 'permanent', code, message: `Montra refused this transaction permanently (${code}).` };
  }
  const revert = decodeRevert(data);
  if (revert) return { action: 'revert', code: code || 'revert', revert, message: revert.message };
  return { action: 'unknown', code, message: (err && err.message) || 'Unknown RPC error' };
}

module.exports = { explainRefusal, decodeRevert, MESSAGES };
```

Run the error tests again. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/montra/abis.json backend/src/montra/abi.js backend/src/montra/abi.test.js backend/src/montra/errors.js backend/src/montra/errors.test.js
git commit -m "feat(montra): ABIs from Montra's abis.json and refusal/revert decoding"
```

---

### Task 7: Nonces, receipts and the sender

**Files:**
- Create: `backend/src/send/nonces.js`, `backend/src/send/receipts.js`, `backend/src/send/sender.js`
- Test: `backend/src/send/nonces.test.js`, `backend/src/send/receipts.test.js`, `backend/src/send/sender.test.js`

**Interfaces:**
- Consumes:
  - `feeFields` and `raiseTo` (Task 5);
  - `scheduler.acquire` (Task 5);
  - `explainRefusal` (Task 6);
  - `RpcError` (Task 4);
  - `DryRunError` (Task 4).
- Produces:
  - **`createNonces({ rpc })`** → `{ next(address) → Promise<number>, confirm(address, nonce), set(address, nonce), forget(address) }`. It is seeded from `eth_getTransactionCount(address, 'pending')`.
  - **`createReceipts({ rpc, intervalMs = 750, batchMax = 50, sleep, now, timeoutMs = 180000 })`** → `{ wait(hash, { timeoutMs }) → Promise<receipt> }`. Polling is shared and batched.
  - **`createSender({ rpc, feeRpc = rpc, scheduler, receipts, nonces, chainId = 99901, dryRun, sleep, maxAttempts = 8 })`** → `{ send(opts) → Promise<SendResult>, resend(opts) → Promise<SendResult> }`.
    - `send({ wallet, tx, kind, priority, persist, reconcile })`:
      - `wallet` is an ethers `Wallet`;
      - `tx` is `{ to, data = '0x', value = 0n, gasLimit }`, or a function `(fees) → that`;
      - `persist` is `async (rec) → void`, where `rec` is `{ status: 'signed' | 'sent' | 'mined' | 'reverted', raw, hash, nonce, receipt? }`;
      - `reconcile` is optional: `async () → 'landed' | 'absent'`.
    - `resend({ address, raw, hash, nonce, kind, priority, persist })` sends identical bytes. Use it on resume after `not-posted`.
    - **`SendResult`** is `{ hash, nonce, raw, receipt }`, or `{ dryRun: true, hash, nonce, raw }`.
    - A failure throws **`SendError`**: `{ message, action, code, revert?, hash? }`.

- [ ] **Step 1: Write the failing nonce and receipt tests**

`backend/src/send/nonces.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNonces } = require('./nonces');
const { fakeRpc } = require('../../test/helpers/fakeRpc');

test('seeds from the pending count once, then tracks locally', async () => {
  const rpc = fakeRpc({ eth_getTransactionCount: ([addr, tag]) => { assert.equal(tag, 'pending'); return '0x5'; } });
  const n = createNonces({ rpc });
  const a = '0x00000000000000000000000000000000000000Aa';
  assert.equal(await n.next(a), 5);
  n.confirm(a, 5);
  assert.equal(await n.next(a), 6);
  n.set(a, 9);
  assert.equal(await n.next(a), 9);
  assert.equal(rpc.calls.length, 1);
  n.forget(a);
  assert.equal(await n.next(a), 5);
});

test('confirm never moves the nonce backwards', async () => {
  const n = createNonces({ rpc: fakeRpc({ eth_getTransactionCount: () => '0x8' }) });
  const a = '0x00000000000000000000000000000000000000bB';
  await n.next(a);
  n.confirm(a, 3);
  assert.equal(await n.next(a), 8);
});
```

`backend/src/send/receipts.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReceipts } = require('./receipts');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { fakeClock } = require('../../test/helpers/clock');

test('polls in batches until each receipt appears', async () => {
  const c = fakeClock(0);
  let polls = 0;
  const rpc = fakeRpc({ eth_getTransactionReceipt: ([h]) => (h === '0xa' || polls > 3 ? { transactionHash: h, status: '0x1' } : null) });
  const origBatch = rpc.batch;
  rpc.batch = async (reqs) => { polls += 1; assert.ok(reqs.length <= 50); return origBatch(reqs); };
  const r = createReceipts({ rpc, intervalMs: 750, sleep: c.sleep, now: c.now });
  const [a, b] = await Promise.all([r.wait('0xa'), r.wait('0xb')]);
  assert.equal(a.transactionHash, '0xa');
  assert.equal(b.transactionHash, '0xb');
  assert.ok(polls >= 4);
});

test('times out with a clear error', async () => {
  const c = fakeClock(0);
  const rpc = fakeRpc({ eth_getTransactionReceipt: () => null });
  const r = createReceipts({ rpc, intervalMs: 1000, sleep: c.sleep, now: c.now });
  await assert.rejects(r.wait('0xdead', { timeoutMs: 5000 }), /no receipt for 0xdead/);
});
```

- [ ] **Step 2: Run them to verify they fail, then implement `nonces.js` and `receipts.js`**

Run: `cd backend && node --test src/send/nonces.test.js src/send/receipts.test.js`. Expected: FAIL (modules missing).

`backend/src/send/nonces.js`:
```js
'use strict';

// The Montra RPC's pending count may or may not include its own queued sends
// (unverified), so the local tracker is authoritative once seeded, and the
// sender corrects it from refusals (nonce-low/high/blocked) and receipts.
function createNonces({ rpc }) {
  const next = new Map();
  const key = (a) => a.toLowerCase();
  return {
    async next(address) {
      const k = key(address);
      if (!next.has(k)) next.set(k, Number(BigInt(await rpc.call('eth_getTransactionCount', [address, 'pending']))));
      return next.get(k);
    },
    confirm(address, nonce) {
      const k = key(address);
      if (!next.has(k) || nonce + 1 > next.get(k)) next.set(k, nonce + 1);
    },
    set(address, nonce) { next.set(key(address), nonce); },
    forget(address) { next.delete(key(address)); },
  };
}

module.exports = { createNonces };
```

`backend/src/send/receipts.js`:
```js
'use strict';

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One shared poller: every waiting hash is checked in one batched request per
// interval, so 25 wallets in flight cost one request every 750 ms, not 25.
function createReceipts({ rpc, intervalMs = 750, batchMax = 50, sleep = defaultSleep, now = Date.now, timeoutMs = 180_000 } = {}) {
  const waiting = new Map(); // hash -> [{ resolve, reject, deadline }]
  let loop = null;

  function wait(hash, opts = {}) {
    const deadline = now() + (opts.timeoutMs ?? timeoutMs);
    return new Promise((resolve, reject) => {
      const list = waiting.get(hash) || [];
      list.push({ resolve, reject, deadline });
      waiting.set(hash, list);
      if (!loop) loop = run().finally(() => { loop = null; });
    });
  }

  async function run() {
    while (waiting.size) {
      const hashes = [...waiting.keys()].slice(0, batchMax);
      let results;
      try {
        results = await rpc.batch(hashes.map((h) => ({ method: 'eth_getTransactionReceipt', params: [h] })));
      } catch {
        results = hashes.map(() => ({ result: null }));
      }
      const t = now();
      hashes.forEach((h, i) => {
        const list = waiting.get(h);
        if (!list) return;
        const receipt = results[i] && results[i].result;
        if (receipt) {
          waiting.delete(h);
          list.forEach((w) => w.resolve(receipt));
          return;
        }
        const keep = list.filter((w) => {
          if (t >= w.deadline) { w.reject(new Error(`no receipt for ${h} after waiting`)); return false; }
          return true;
        });
        if (keep.length) waiting.set(h, keep); else waiting.delete(h);
      });
      if (waiting.size) await sleep(intervalMs);
    }
  }

  return { wait };
}

module.exports = { createReceipts };
```

Run both test files again. Expected: PASS.

- [ ] **Step 3: Write the failing sender tests**

`backend/src/send/sender.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, Transaction, keccak256 } = require('ethers');
const { createSender, SendError } = require('./sender');
const { createNonces } = require('./nonces');
const { RpcError } = require('../rpc/client');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { fakeClock } = require('../../test/helpers/clock');

const KEY = '0x' + '11'.repeat(32);
const TO = '0x00000000000000000000000000000000000000c0';

function setup({ sendHandler, receipt = { status: '0x1' }, dryRun = false, count = '0x0' } = {}) {
  const c = fakeClock(0);
  const sent = [];
  const rpc = fakeRpc({
    eth_getBlockByNumber: () => ({ baseFeePerGas: '0x1dcd6500' }),
    eth_getTransactionCount: () => count,
    eth_sendRawTransaction: (params, i) => { sent.push(params[0]); return sendHandler ? sendHandler(params[0], sent.length) : keccak256(params[0]); },
    eth_getTransactionReceipt: ([h]) => ({ transactionHash: h, ...receipt }),
  });
  const scheduler = { acquire: async () => {} };
  const receipts = { wait: async (h) => ({ transactionHash: h, ...receipt }) };
  const sender = createSender({ rpc, scheduler, receipts, nonces: createNonces({ rpc }), dryRun, sleep: c.sleep });
  return { sender, sent, rpc, clock: c, wallet: new Wallet(KEY) };
}

test('signs a complete type-2 transaction with tip 0 and persists before sending', async () => {
  const { sender, sent, wallet } = setup();
  const records = [];
  const out = await sender.send({ wallet, tx: { to: TO, value: 5n, gasLimit: 21000n }, kind: 'transfer', persist: async (r) => records.push(r) });
  const tx = Transaction.from(sent[0]);
  assert.equal(tx.type, 2);
  assert.equal(tx.chainId, 99901n);
  assert.equal(tx.maxPriorityFeePerGas, 0n);
  assert.equal(tx.maxFeePerGas, 1_000_000_000n);
  assert.equal(tx.gasLimit, 21000n);
  assert.equal(tx.nonce, 0);
  assert.equal(tx.from, wallet.address);
  assert.deepEqual(records.map((r) => r.status), ['signed', 'sent', 'mined']);
  assert.equal(records[0].raw, sent[0]);
  assert.equal(out.hash, keccak256(sent[0]));
});

test('dry run signs and returns without broadcasting', async () => {
  const { sender, sent, wallet } = setup({ dryRun: true });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(out.dryRun, true);
  assert.equal(sent.length, 0);
});

test('a wait refusal resends the identical bytes after retryAfter', async () => {
  const { sender, sent, wallet, clock } = setup({ sendHandler: (raw, n) => { if (n === 1) throw new RpcError({ code: -32005, data: { montra: 'busy', retryAfter: 4 } }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.ok(clock.now() >= 4000);
});

test('nonce-low re-signs at next', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw new RpcError({ code: -32005, data: { montra: 'nonce-low', next: 7 } }); return keccak256(raw); } });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  assert.equal(Transaction.from(sent[1]).nonce, 7);
  assert.equal(out.nonce, 7);
});

test('fee-low re-signs at the same nonce with the needed cap', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: (raw, n) => { if (n === 1) throw new RpcError({ code: -32005, data: { montra: 'fee-low', need: '0x77359400' } }); return keccak256(raw); } });
  await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } });
  const [a, b] = sent.map((r) => Transaction.from(r));
  assert.equal(a.nonce, b.nonce);
  assert.equal(b.maxFeePerGas, 2_000_000_000n);
});

test('not-posted reconciles first: landed means no resend', async () => {
  const { sender, sent, wallet } = setup({ sendHandler: () => { throw new RpcError({ code: -32005, data: { montra: 'not-posted' } }); } });
  const out = await sender.send({ wallet, tx: { to: TO, gasLimit: 21000n }, reconcile: async () => 'landed' });
  assert.equal(sent.length, 1);
  assert.ok(out.receipt);
});

test('permanent refusals and reverts throw SendError with the decoded reason', async () => {
  const { sender, wallet } = setup({ sendHandler: () => { throw new RpcError({ code: -32005, data: { montra: 'scope' } }); } });
  await assert.rejects(sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } }), (e) => e instanceof SendError && e.action === 'permanent' && e.code === 'scope');
});

test('a reverted receipt throws and is persisted as reverted', async () => {
  const { sender, wallet } = setup({ receipt: { status: '0x0' } });
  const records = [];
  await assert.rejects(sender.send({ wallet, tx: { to: TO, gasLimit: 21000n }, persist: async (r) => records.push(r) }), (e) => e.action === 'reverted');
  assert.equal(records.at(-1).status, 'reverted');
});

test('sends from one account are serial', async () => {
  const { sender, sent, wallet } = setup();
  await Promise.all([1, 2, 3].map(() => sender.send({ wallet, tx: { to: TO, gasLimit: 21000n } })));
  assert.deepEqual(sent.map((r) => Transaction.from(r).nonce), [0, 1, 2]);
});

test('tx may be a function of the fee fields (sweeps)', async () => {
  const { sender, sent, wallet } = setup();
  await sender.send({ wallet, tx: (fees) => ({ to: TO, gasLimit: 21000n, value: 10n ** 18n - 21000n * fees.maxFeePerGas }) });
  const tx = Transaction.from(sent[0]);
  assert.equal(tx.value, 10n ** 18n - 21000n * 1_000_000_000n);
});
```

- [ ] **Step 4: Run them to verify they fail, then implement `backend/src/send/sender.js`**

Run: `cd backend && node --test src/send/sender.test.js`. Expected: FAIL (module missing).

```js
'use strict';
const { keccak256 } = require('ethers');
const { feeFields, raiseTo } = require('./fees');
const { explainRefusal } = require('../montra/errors');

class SendError extends Error {
  constructor(message, { action, code, revert, hash } = {}) {
    super(message);
    this.name = 'SendError';
    this.action = action;
    this.code = code;
    this.revert = revert;
    this.hash = hash;
  }
}

const noop = async () => {};
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The only code that signs and broadcasts. One account at a time (the next
// send from an address waits for the previous one's receipt), every
// transaction fully specified (type 2, tip 0), and the signed bytes persisted
// before they go out so a restart can reconcile instead of guessing.
function createSender({ rpc, feeRpc = rpc, scheduler, receipts, nonces, chainId = 99901, dryRun = true, sleep = defaultSleep, maxAttempts = 8 }) {
  const chains = new Map(); // lowercased address -> tail promise

  function serial(address, fn) {
    const k = address.toLowerCase();
    const prev = chains.get(k) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    chains.set(k, run);
    return run;
  }

  async function sign(wallet, tx, fees, nonce) {
    const body = typeof tx === 'function' ? tx(fees) : tx;
    if (body.gasLimit === undefined) throw new Error('every transaction needs an explicit gasLimit');
    const raw = await wallet.signTransaction({
      type: 2,
      chainId,
      nonce,
      to: body.to,
      data: body.data || '0x',
      value: body.value ?? 0n,
      gasLimit: body.gasLimit,
      maxPriorityFeePerGas: 0n,
      maxFeePerGas: fees.maxFeePerGas,
    });
    return { raw, hash: keccak256(raw) };
  }

  async function finish({ address, hash, raw, nonce, persist }) {
    await persist({ status: 'sent', raw, hash, nonce });
    const receipt = await receipts.wait(hash);
    nonces.confirm(address, nonce);
    const ok = receipt.status === '0x1' || receipt.status === 1 || receipt.status === 1n;
    await persist({ status: ok ? 'mined' : 'reverted', raw, hash, nonce, receipt });
    if (!ok) throw new SendError('The transaction was mined but reverted.', { action: 'reverted', hash });
    return { hash, nonce, raw, receipt };
  }

  async function broadcast({ address, raw, hash, nonce, kind, priority, persist, reconcile, resign }) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await scheduler.acquire(kind, priority);
      try {
        await rpc.call('eth_sendRawTransaction', [raw]);
        return finish({ address, hash, raw, nonce, persist });
      } catch (err) {
        const r = explainRefusal(err);
        switch (r.action) {
          case 'wait':
            await sleep(r.retryAfterSec * 1000);
            continue;
          case 'reconcile': {
            const state = reconcile ? await reconcile() : (await rpc.call('eth_getTransactionReceipt', [hash])) ? 'landed' : 'absent';
            if (state === 'landed') return finish({ address, hash, raw, nonce, persist });
            await sleep(2000);
            continue;
          }
          case 'use-next':
          case 'resign-next':
          case 'raise-fee':
            if (!resign) throw new SendError(r.message, { action: r.action, code: r.code, hash });
            ({ raw, hash, nonce } = await resign(r));
            await persist({ status: 'signed', raw, hash, nonce });
            continue;
          default:
            throw new SendError(r.message, { action: r.action, code: r.code, revert: r.revert, hash });
        }
      }
    }
    throw new SendError(`Gave up after ${maxAttempts} attempts.`, { action: 'exhausted', hash });
  }

  function send({ wallet, tx, kind = 'trade', priority = 1, persist = noop, reconcile }) {
    const address = wallet.address;
    return serial(address, async () => {
      let fees = await feeFields(feeRpc, chainId);
      let nonce = await nonces.next(address);
      let { raw, hash } = await sign(wallet, tx, fees, nonce);
      await persist({ status: 'signed', raw, hash, nonce });
      if (dryRun) return { dryRun: true, hash, nonce, raw };
      const resign = async (r) => {
        if (r.action === 'raise-fee') fees = raiseTo(fees, r.need);
        else { nonce = r.next; nonces.set(address, nonce); fees = await feeFields(feeRpc, chainId); }
        ({ raw, hash } = await sign(wallet, tx, fees, nonce));
        return { raw, hash, nonce };
      };
      return broadcast({ address, raw, hash, nonce, kind, priority, persist, reconcile, resign });
    });
  }

  // Resume path: send exactly these bytes again (after a restart, or after a
  // not-posted that did not land). Never re-signs.
  function resend({ address, raw, hash, nonce, kind = 'trade', priority = 1, persist = noop, reconcile }) {
    return serial(address, async () => {
      if (dryRun) return { dryRun: true, hash, nonce, raw };
      const existing = await rpc.call('eth_getTransactionReceipt', [hash]);
      if (existing) return finish({ address, hash, raw, nonce, persist });
      return broadcast({ address, raw, hash, nonce, kind, priority, persist, reconcile });
    });
  }

  return { send, resend };
}

module.exports = { createSender, SendError };
```

`finish` is returned from inside a `try` in `broadcast`, so a receipt-wait failure would be caught and treated as a refusal. To avoid that, restructure: `let sentOk = false; try { await rpc.call(...); sentOk = true; } catch (err) { … }` and call `return finish(...)` after the `try/catch` when `sentOk` is true. The tests above must still pass.

Run the sender tests again. Expected: PASS.

- [ ] **Step 5: Run all backend tests**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/send
git commit -m "feat(send): per-account serial sender with Montra refusal handling, nonces and batched receipts"
```

---

### Task 8: Registry, quotes, the launch menu, and the cached Montra facade

**Files:**
- Create: `backend/src/montra/call.js`, `backend/src/montra/registry.js`, `backend/src/montra/quotes.js`, `backend/src/montra/rows.js`, `backend/src/montra/index.js`
- Test: `backend/src/montra/call.test.js`, `registry.test.js`, `quotes.test.js`, `rows.test.js`, `index.test.js`
- Create: `backend/test/helpers/ethCall.js`, a fake `eth_call` router for contract reads

**Interfaces:**
- Consumes: the `abi.js` Interfaces (Task 6), and `rpc.call` / `rpc.batch` (Task 4).
- Produces:
  - **`callView(rpc, { to, iface, fn, args = [], blockTag = 'latest', from, value })`** → an ethers `Result`.
  - **`callMany(rpc, calls, { blockTag })`** → `Result[]`. It batches in chunks of 50, and throws the first error with its decoded revert.
  - **`latestBlock(rpc)`** → `{ number: number, timestamp: number, baseFeePerGas: bigint }`.
  - **`loadAddresses(rpc, registry)`** → `{ factory, lens, router, poolManager, quoteRegistry, universalRouter, permit2, quoter, hooks: string[] }`, every address checksummed.
  - **`isKnownHook(rpc, registry, hook)`** → `boolean`.
  - **`listQuotes(rpc, addrs)`** → `[{ address, symbol, decimals, native: boolean }]`, enabled quotes only, HYPE first.
  - **`loadMenu(rpc, factory)`** → `Row[]`, where `Row = { id: number, quote: string, totalFeePips: number, tierPct: number, window: null | { startPips: number, seconds: number }, enabled: boolean, moduleSetId: number }`.
  - **`findRow(menu, { quote, tierPct, windowSec })`** → `Row | null` (`windowSec` 0 means no window).
  - **`getModuleSet(rpc, factory, moduleSetId)`** → `{ hook, tokenMaster, splitterMaster }`.
  - **`createMontra({ rpc, registry, ttlMs = 60000, now })`** → `{ addresses({ fresh }), menu({ fresh }), quotes({ fresh }) }`, each cached for `ttlMs`.

The struct field names used below (`quote`, `totalFeePips`, `earlyBuyFeeStartPips`, `earlyBuyFeeWindow`, `enabled`, `moduleSetId`, `hook`, `tokenMaster`, `splitterMaster`) are the expected ones. Rename them in `normalizeRow` / `getModuleSet` **only** to the exact names in `docs/research/implementation-facts.md` §1 and §3. How the quote registry lists its enabled quotes is also in §3. Implement `listQuotes` that way.

- [ ] **Step 1: Write the fake `eth_call` helper**

`backend/test/helpers/ethCall.js`:
```js
'use strict';
const { getAddress } = require('ethers');

// contracts: { [address]: { iface, fns: { [fnName]: (args, tx) => resultArray } } }
// Returns an eth_call handler for fakeRpc. Unknown targets or functions throw.
function ethCallHandler(contracts) {
  const byAddr = new Map(Object.entries(contracts).map(([a, c]) => [getAddress(a), c]));
  return ([tx]) => {
    const c = byAddr.get(getAddress(tx.to));
    if (!c) throw new Error(`eth_call to unknown ${tx.to}`);
    const parsed = c.iface.parseTransaction({ data: tx.data, value: tx.value || 0 });
    const fn = c.fns[parsed.name];
    if (!fn) throw new Error(`eth_call: no fake for ${parsed.name}`);
    const out = fn(parsed.args, tx);
    if (typeof out === 'string' && out.startsWith('0x')) return out;
    return c.iface.encodeFunctionResult(parsed.name, out);
  };
}

module.exports = { ethCallHandler };
```

- [ ] **Step 2: Write the failing tests**

`backend/src/montra/call.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { callView, callMany, latestBlock } = require('./call');
const { ERC20 } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const TOKEN = '0x00000000000000000000000000000000000000d1';

test('callView encodes, calls at the block tag, decodes', async () => {
  const rpc = fakeRpc({ eth_call: ethCallHandler({ [TOKEN]: { iface: ERC20, fns: { balanceOf: () => [42n] } } }) });
  const r = await callView(rpc, { to: TOKEN, iface: ERC20, fn: 'balanceOf', args: [TOKEN], blockTag: '0x10' });
  assert.equal(r[0], 42n);
  assert.equal(rpc.calls[0].params[1], '0x10');
});

test('callMany batches and keeps order', async () => {
  const rpc = fakeRpc({ eth_call: ethCallHandler({ [TOKEN]: { iface: ERC20, fns: { decimals: () => [18n], symbol: () => ['MONTRA'] } } }) });
  const [d, s] = await callMany(rpc, [
    { to: TOKEN, iface: ERC20, fn: 'decimals' },
    { to: TOKEN, iface: ERC20, fn: 'symbol' },
  ]);
  assert.equal(d[0], 18n);
  assert.equal(s[0], 'MONTRA');
});

test('latestBlock returns numbers and the base fee', async () => {
  const rpc = fakeRpc({ eth_getBlockByNumber: () => ({ number: '0x64', timestamp: '0x5f5e100', baseFeePerGas: '0x1dcd6500' }) });
  assert.deepEqual(await latestBlock(rpc), { number: 100, timestamp: 100000000, baseFeePerGas: 500000000n });
});
```

`backend/src/montra/registry.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeBytes32String, decodeBytes32String } = require('ethers');
const { loadAddresses, isKnownHook } = require('./registry');
const { REGISTRY } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const REG = '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7';
const BOOK = {
  factory: '0x0000000000000000000000000000000000000f01', lens: '0x0000000000000000000000000000000000000f02',
  router: '0x0000000000000000000000000000000000000f03', poolManager: '0x0000000000000000000000000000000000000f04',
  quoteRegistry: '0x0000000000000000000000000000000000000f05', universalRouter: '0x0000000000000000000000000000000000000f06',
  permit2: '0x0000000000000000000000000000000000000f07', quoter: '0x0000000000000000000000000000000000000f08',
};
const HOOK = '0x0000000000000000000000000000000000000f09';

function registryRpc() {
  return fakeRpc({ eth_call: ethCallHandler({ [REG]: { iface: REGISTRY, fns: {
    get: ([key]) => [BOOK[decodeBytes32String(key)] || '0x0000000000000000000000000000000000000000'],
    hooks: () => [[HOOK]],
    isKnownHook: ([h]) => [h.toLowerCase() === HOOK.toLowerCase()],
  } } }) });
}

test('loads every name the console needs from the live registry', async () => {
  const a = await loadAddresses(registryRpc(), REG);
  for (const [k, v] of Object.entries(BOOK)) assert.equal(a[k], v, k);
  assert.deepEqual(a.hooks, [HOOK]);
});

test('a name the registry does not know is an error, never a zero address', async () => {
  const rpc = fakeRpc({ eth_call: ethCallHandler({ [REG]: { iface: REGISTRY, fns: { get: () => ['0x0000000000000000000000000000000000000000'], hooks: () => [[]] } } }) });
  await assert.rejects(loadAddresses(rpc, REG), /registry has no "factory"/);
});

test('isKnownHook asks the registry', async () => {
  assert.equal(await isKnownHook(registryRpc(), REG, HOOK), true);
  assert.equal(await isKnownHook(registryRpc(), REG, BOOK.lens), false);
});

test('keys are ASCII right-padded bytes32', () => {
  assert.equal(encodeBytes32String('factory').length, 66);
});
```

`backend/src/montra/rows.test.js`. Build `getConfig` results with `FACTORY.getFunction('getConfig').outputs`, so the tuple shape is always the real one:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMenu, findRow, normalizeRow } = require('./rows');
const { FACTORY, HYPE } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const FACTORY_ADDR = '0x0000000000000000000000000000000000000f01';
const MONTRA = '0x00000000000000000000000000000000000000aa';

// Field values by the names normalizeRow reads (see implementation-facts.md §3).
const RAW = [
  { quote: HYPE, totalFeePips: 10000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, enabled: true, moduleSetId: 1 },
  { quote: HYPE, totalFeePips: 20000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, enabled: true, moduleSetId: 1 },
  { quote: HYPE, totalFeePips: 10000, earlyBuyFeeStartPips: 990000, earlyBuyFeeWindow: 5, enabled: true, moduleSetId: 1 },
  { quote: MONTRA, totalFeePips: 10000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, enabled: false, moduleSetId: 2 },
];

function encodeConfig(fields) {
  // Fill the real output tuple by component name; unknown components get zero values.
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
  } } }) });
}

test('loads every row and normalizes tier and window', async () => {
  const menu = await loadMenu(menuRpc(), FACTORY_ADDR);
  assert.equal(menu.length, 4);
  assert.deepEqual(pick(menu[0]), { id: 0, quote: HYPE, tierPct: 1, window: null, enabled: true });
  assert.deepEqual(pick(menu[2]), { id: 2, quote: HYPE, tierPct: 1, window: { startPips: 990000, seconds: 5 }, enabled: true });
});

test('findRow matches quote, tier and window, enabled rows only', async () => {
  const menu = await loadMenu(menuRpc(), FACTORY_ADDR);
  assert.equal(findRow(menu, { quote: HYPE, tierPct: 2, windowSec: 0 }).id, 1);
  assert.equal(findRow(menu, { quote: HYPE, tierPct: 1, windowSec: 5 }).id, 2);
  assert.equal(findRow(menu, { quote: MONTRA, tierPct: 1, windowSec: 0 }), null);
  assert.equal(findRow(menu, { quote: HYPE, tierPct: 3, windowSec: 0 }), null);
});

function pick({ id, quote, tierPct, window, enabled }) { return { id, quote, tierPct, window, enabled }; }
```

`backend/src/montra/quotes.test.js`: fake the quote registry exactly as `implementation-facts.md` §3 says it lists enabled quotes. Assert that HYPE comes first (`native: true`, 18 decimals, symbol `HYPE`), that each ERC-20 quote carries `symbol` and `decimals` read from the token, and that disabled quotes are absent.

`backend/src/montra/index.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMontra } = require('./index');
const { fakeClock } = require('../../test/helpers/clock');

test('caches each read for ttlMs, and fresh forces a reload', async () => {
  const c = fakeClock(0);
  let loads = 0;
  const m = createMontra({ rpc: {}, registry: '0x1', ttlMs: 1000, now: c.now, loaders: { addresses: async () => { loads += 1; return { factory: '0xf' }; } } });
  await m.addresses();
  await m.addresses();
  assert.equal(loads, 1);
  c.advance(1001);
  await m.addresses();
  assert.equal(loads, 2);
  await m.addresses({ fresh: true });
  assert.equal(loads, 3);
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `cd backend && node --test src/montra/call.test.js src/montra/registry.test.js src/montra/rows.test.js src/montra/quotes.test.js src/montra/index.test.js`
Expected: FAIL (modules missing).

- [ ] **Step 4: Implement**

`backend/src/montra/call.js`:
```js
'use strict';
const { toQuantity } = require('ethers');
const { decodeRevert } = require('./errors');
const { RpcError } = require('../rpc/client');

function txFor({ to, iface, fn, args = [], from, value }) {
  const tx = { to, data: iface.encodeFunctionData(fn, args) };
  if (from) tx.from = from;
  if (value !== undefined && value !== null) tx.value = toQuantity(value);
  return tx;
}

function withRevert(err) {
  const revert = err instanceof RpcError ? decodeRevert(err.data) : null;
  if (revert) { err.revert = revert; err.message = `${err.message}: ${revert.name}`; }
  return err;
}

async function callView(rpc, opts) {
  const { iface, fn, blockTag = 'latest' } = opts;
  try {
    const out = await rpc.call('eth_call', [txFor(opts), blockTag]);
    return iface.decodeFunctionResult(fn, out);
  } catch (err) {
    throw withRevert(err);
  }
}

async function callMany(rpc, calls, { blockTag = 'latest' } = {}) {
  const results = [];
  for (let i = 0; i < calls.length; i += 50) {
    const chunk = calls.slice(i, i + 50);
    const out = await rpc.batch(chunk.map((c) => ({ method: 'eth_call', params: [txFor(c), c.blockTag || blockTag] })));
    out.forEach((o, j) => {
      if (o.error) throw withRevert(o.error);
      results.push(chunk[j].iface.decodeFunctionResult(chunk[j].fn, o.result));
    });
  }
  return results;
}

async function latestBlock(rpc) {
  const b = await rpc.call('eth_getBlockByNumber', ['latest', false]);
  return { number: Number(BigInt(b.number)), timestamp: Number(BigInt(b.timestamp)), baseFeePerGas: BigInt(b.baseFeePerGas ?? 0) };
}

module.exports = { callView, callMany, latestBlock, txFor };
```

`backend/src/montra/registry.js`:
```js
'use strict';
const { encodeBytes32String, getAddress, ZeroAddress } = require('ethers');
const { REGISTRY } = require('./abi');
const { callMany, callView } = require('./call');

const NAMES = ['factory', 'lens', 'router', 'poolManager', 'quoteRegistry', 'universalRouter', 'permit2', 'quoter'];

async function loadAddresses(rpc, registry) {
  const results = await callMany(rpc, [
    ...NAMES.map((name) => ({ to: registry, iface: REGISTRY, fn: 'get', args: [encodeBytes32String(name)] })),
    { to: registry, iface: REGISTRY, fn: 'hooks' },
  ]);
  const out = {};
  NAMES.forEach((name, i) => {
    const addr = results[i][0];
    if (!addr || addr === ZeroAddress) throw new Error(`registry has no "${name}"`);
    out[name] = getAddress(addr);
  });
  out.hooks = [...results[NAMES.length][0]].map(getAddress);
  return out;
}

async function isKnownHook(rpc, registry, hook) {
  const [known] = await callView(rpc, { to: registry, iface: REGISTRY, fn: 'isKnownHook', args: [hook] });
  return Boolean(known);
}

module.exports = { loadAddresses, isKnownHook, NAMES };
```

`backend/src/montra/rows.js`:
```js
'use strict';
const { getAddress } = require('ethers');
const { FACTORY } = require('./abi');
const { callView, callMany } = require('./call');

// Field names: docs/research/implementation-facts.md §3. Rename here only.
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
    moduleSetId: Number(cfg.moduleSetId),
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
  return menu.find((r) => r.enabled && r.quote === q && r.tierPct === tierPct && (r.window ? r.window.seconds : 0) === windowSec) || null;
}

async function getModuleSet(rpc, factory, moduleSetId) {
  const [set] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'getModuleSet', args: [moduleSetId] });
  return { hook: getAddress(set.hook), tokenMaster: getAddress(set.tokenMaster), splitterMaster: getAddress(set.splitterMaster) };
}

module.exports = { loadMenu, findRow, normalizeRow, getModuleSet };
```

`backend/src/montra/quotes.js`: implement `listQuotes(rpc, addrs)` from `implementation-facts.md` §3's listing recipe. For each enabled ERC-20 quote, read `symbol()` and `decimals()` in one `callMany`. Return HYPE first as `{ address: HYPE, symbol: 'HYPE', decimals: 18, native: true }`.

`backend/src/montra/index.js`:
```js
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
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/montra backend/test/helpers/ethCall.js
git commit -m "feat(montra): live registry, quote list and launch menu with a cached facade"
```

---

### Task 9: The launch builder, predictions, simulation and receipt decoding

**Files:**
- Create: `backend/src/montra/launch.js`, `backend/src/montra/launch.test.js`

**Interfaces:**
- Consumes:
  - `FACTORY`, `POOL_MANAGER`, `HYPE` (Task 6);
  - `callView`, `txFor` (Task 8);
  - `decodeRevert` (Task 6).
- Produces:
  - **Predictions:**
    - `newSalt()` → a 0x-prefixed 32-byte hex string;
    - `predictTokenLocal({ factory, sender, salt, tokenMaster })` → a checksummed address;
    - `predictTokenOnChain(rpc, factory, { sender, salt, configId })` → an address;
    - `predictSplitterOnChain(rpc, factory, { configId, poolId })` → an address;
    - `poolKeyFor({ quote, token, hook })` → `{ currency0, currency1, fee: 0x800000, tickSpacing: 200, hooks }`;
    - `poolIdOf(key)` → bytes32.
  - **Building:**
    - `buildLaunchParams(input)` → the `LaunchParams` object, with field names exactly as in the ABI tuple;
    - `encodeLaunch(params)` → calldata;
    - `launchValue({ quote, launchFee, firstBuyAmount })` → bigint.
  - **Calls:**
    - `quoteFirstBuy(rpc, { factory, from, params, value })` → `received: bigint`;
    - `simulateLaunch(rpc, { factory, from, params, value })` → `{ token, poolId }`;
    - `estimateLaunchGas(rpc, { factory, from, params, value })` → `bigint`, the estimate × 1.3 rounded up.
  - **Receipt:** `decodeLaunchReceipt(receipt, { factory, poolManager })` → `{ token, poolId, creator, configId, feeRecipients, firstBuyIn, firstBuyOut, key }`.
  - **Errors:** `LaunchSimulationError` with `.revert`.

`buildLaunchParams(input)` takes:
```
{ name, symbol, metadataURI, logoURI, description, socials: { telegram, twitter, discord, website },
  configId, supply /* bigint wei, 0n = default */, salt, feeRecipients: string[], feeShares: number[],
  firstBuyAmount: bigint, firstBuyMinOut: bigint }
```
It fills `profile.socials.extra = ''` and a zero `permit` (`{ deadline: 0n, v: 0, r: ZeroHash, s: ZeroHash }`). The field names of the tuple and of `TokenLaunched`'s args come from `implementation-facts.md` §1. Use them exactly.

- [ ] **Step 1: Write the failing tests**

`backend/src/montra/launch.test.js`. The pool-id vector below is LiquidV's real pool. The token-address vector's `sender`, `salt`, `configId` and `tokenMaster` must be copied from `implementation-facts.md` §2, vector 1:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MaxUint256 } = require('ethers');
const L = require('./launch');
const { FACTORY, POOL_MANAGER, HYPE, ALL_ERRORS } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { RpcError } = require('../rpc/client');

const LIQUIDV = {
  token: '0xd12609ddb1cd18280c7c14fb2cb5091cfea37f2d',
  hook: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC',
  poolId: '0xf8fd4b7062bba1c01d8d981e982cc80a8598a787280ce0c4ef08fee659a5217a',
};

test('poolId of LiquidV matches its live pool', () => {
  const key = L.poolKeyFor({ quote: HYPE, token: LIQUIDV.token, hook: LIQUIDV.hook });
  assert.equal(key.currency0, HYPE);
  assert.equal(key.fee, 0x800000);
  assert.equal(key.tickSpacing, 200);
  assert.equal(L.poolIdOf(key), LIQUIDV.poolId);
});

test('currencies are sorted numerically', () => {
  const a = '0x00000000000000000000000000000000000000ff';
  const b = '0x0000000000000000000000000000000000000100';
  assert.equal(L.poolKeyFor({ quote: b, token: a, hook: LIQUIDV.hook }).currency0.toLowerCase(), a);
});

test('local CREATE2 prediction reproduces a real launch (facts §2 vector 1)', () => {
  const V = require('../../test/fixtures/launchVectors.json').vector1;
  assert.equal(L.predictTokenLocal({ factory: V.factory, sender: V.sender, salt: V.salt, tokenMaster: V.tokenMaster }).toLowerCase(), V.token.toLowerCase());
});

test('buildLaunchParams fills profile, permit and fee route', () => {
  const p = L.buildLaunchParams({
    name: 'Test', symbol: 'TST', metadataURI: 'ipfs://doc', logoURI: 'ipfs://img', description: 'd',
    socials: { twitter: 'https://x.com/t' }, configId: 0, supply: 0n, salt: '0x' + '01'.repeat(32),
    feeRecipients: [], feeShares: [], firstBuyAmount: 10n ** 18n, firstBuyMinOut: 5n,
  });
  assert.equal(p.profile.socials.extra, '');
  assert.equal(p.profile.socials.telegram, '');
  assert.equal(p.permit.deadline, 0n);
  const data = L.encodeLaunch(p);
  assert.equal(data.slice(0, 10), '0x579ba2d5');
  const back = FACTORY.decodeFunctionData('launch', data)[0];
  assert.equal(back.symbol, 'TST');
  assert.equal(back.firstBuyAmount, 10n ** 18n);
});

test('launch value: fee + first buy on HYPE rows, fee only on ERC-20 rows', () => {
  assert.equal(L.launchValue({ quote: HYPE, launchFee: 3n, firstBuyAmount: 10n }), 13n);
  assert.equal(L.launchValue({ quote: '0x00000000000000000000000000000000000000aa', launchFee: 3n, firstBuyAmount: 10n }), 3n);
});

test('quoteFirstBuy reads the received amount out of FirstBuySlippage', async () => {
  const err = ALL_ERRORS.getError('FirstBuySlippage');
  const args = err.inputs.map((i, k) => (k === 0 ? 12345n : i.baseType === 'address' ? HYPE : 0n));
  const rpc = fakeRpc({ eth_call: ([tx]) => {
    const p = FACTORY.decodeFunctionData('launch', tx.data)[0];
    assert.equal(p.firstBuyMinOut, MaxUint256);
    throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('FirstBuySlippage', args) });
  } });
  const params = L.buildLaunchParams({ name: 'a', symbol: 'a', metadataURI: '', logoURI: '', description: '', socials: {}, configId: 0, supply: 0n, salt: L.newSalt(), feeRecipients: [], feeShares: [], firstBuyAmount: 1n, firstBuyMinOut: 0n });
  assert.equal(await L.quoteFirstBuy(rpc, { factory: '0x0000000000000000000000000000000000000f01', from: HYPE, params, value: 1n }), 12345n);
});

test('simulateLaunch decodes (token, poolId) and turns reverts into LaunchSimulationError', async () => {
  const ok = fakeRpc({ eth_call: () => FACTORY.encodeFunctionResult('launch', [LIQUIDV.token, LIQUIDV.poolId]) });
  const params = L.buildLaunchParams({ name: 'a', symbol: 'a', metadataURI: '', logoURI: '', description: '', socials: {}, configId: 0, supply: 0n, salt: L.newSalt(), feeRecipients: [], feeShares: [], firstBuyAmount: 0n, firstBuyMinOut: 0n });
  const r = await L.simulateLaunch(ok, { factory: '0x0000000000000000000000000000000000000f01', from: HYPE, params, value: 0n });
  assert.equal(r.token.toLowerCase(), LIQUIDV.token);
  assert.equal(r.poolId, LIQUIDV.poolId);
  const bad = fakeRpc({ eth_call: () => { throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('IncorrectValue', ALL_ERRORS.getError('IncorrectValue').inputs.map(() => 0n)) }); } });
  await assert.rejects(L.simulateLaunch(bad, { factory: '0x0000000000000000000000000000000000000f01', from: HYPE, params, value: 0n }), (e) => e instanceof L.LaunchSimulationError && e.revert.name === 'IncorrectValue');
});

test('estimateLaunchGas pads by 1.3x', async () => {
  const rpc = fakeRpc({ eth_estimateGas: () => '0x100000' });
  const params = L.buildLaunchParams({ name: 'a', symbol: 'a', metadataURI: '', logoURI: '', description: '', socials: {}, configId: 0, supply: 0n, salt: L.newSalt(), feeRecipients: [], feeShares: [], firstBuyAmount: 0n, firstBuyMinOut: 0n });
  assert.equal(await L.estimateLaunchGas(rpc, { factory: '0x0000000000000000000000000000000000000f01', from: HYPE, params, value: 0n }), (0x100000n * 13n + 9n) / 10n);
});
```

Add `decodeLaunchReceipt` tests: build a receipt with one `TokenLaunched` log from `FACTORY.encodeEventLog(...)` and one `Initialize` log from `POOL_MANAGER.encodeEventLog(...)`, using the argument names in facts §1, and assert every decoded field. Add a case where the receipt has no `TokenLaunched` log (expect a throw: `/no TokenLaunched/`).

Create `backend/test/fixtures/launchVectors.json` from facts §2. Write it as `{ "vector1": { "factory", "sender", "salt", "configId", "tokenMaster", "token" }, "vector2": {…} }`, and add a test for vector 2 too.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/montra/launch.test.js`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement `backend/src/montra/launch.js`**

```js
'use strict';
const { AbiCoder, keccak256, getCreate2Address, concat, getAddress, ZeroHash, MaxUint256, randomBytes, hexlify, toQuantity } = require('ethers');
const { FACTORY, POOL_MANAGER, HYPE } = require('./abi');
const { callView, txFor } = require('./call');
const { decodeRevert } = require('./errors');

const coder = AbiCoder.defaultAbiCoder();
const DYNAMIC_FEE = 0x800000;
const TICK_SPACING = 200;
const CLONE_PREFIX = '0x3d602d80600a3d3981f3363d3d373d3d3d363d73';
const CLONE_SUFFIX = '0x5af43d82803e903d91602b57fd5bf3';

class LaunchSimulationError extends Error {
  constructor(message, revert) { super(message); this.name = 'LaunchSimulationError'; this.revert = revert; }
}

const newSalt = () => hexlify(randomBytes(32));

function predictTokenLocal({ factory, sender, salt, tokenMaster }) {
  const deploySalt = keccak256(coder.encode(['address', 'bytes32'], [sender, salt]));
  const initCodeHash = keccak256(concat([CLONE_PREFIX, getAddress(tokenMaster), CLONE_SUFFIX]));
  return getCreate2Address(getAddress(factory), deploySalt, initCodeHash);
}

function poolKeyFor({ quote, token, hook }) {
  const q = getAddress(quote);
  const t = getAddress(token);
  const [currency0, currency1] = BigInt(q) < BigInt(t) ? [q, t] : [t, q];
  return { currency0, currency1, fee: DYNAMIC_FEE, tickSpacing: TICK_SPACING, hooks: getAddress(hook) };
}

function poolIdOf(key) {
  return keccak256(coder.encode(['address', 'address', 'uint24', 'int24', 'address'], [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
}

function buildLaunchParams(i) {
  const s = i.socials || {};
  return {
    name: i.name,
    symbol: i.symbol,
    metadataURI: i.metadataURI,
    profile: {
      logo: i.logoURI,
      description: i.description || '',
      socials: { telegram: s.telegram || '', twitter: s.twitter || '', discord: s.discord || '', website: s.website || '', extra: '' },
    },
    configId: i.configId,
    supply: i.supply ?? 0n,
    salt: i.salt,
    feeRecipients: i.feeRecipients || [],
    feeShares: i.feeShares || [],
    firstBuyAmount: i.firstBuyAmount ?? 0n,
    firstBuyMinOut: i.firstBuyMinOut ?? 0n,
    permit: { deadline: 0n, v: 0, r: ZeroHash, s: ZeroHash },
  };
}

const encodeLaunch = (params) => FACTORY.encodeFunctionData('launch', [params]);

function launchValue({ quote, launchFee, firstBuyAmount }) {
  return getAddress(quote) === HYPE ? launchFee + firstBuyAmount : launchFee;
}

async function predictTokenOnChain(rpc, factory, { sender, salt, configId }) {
  const [addr] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'predictTokenAddress', args: [sender, salt, configId] });
  return getAddress(addr);
}

async function predictSplitterOnChain(rpc, factory, { configId, poolId }) {
  const [addr] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'predictSplitterAddress', args: [configId, poolId] });
  return getAddress(addr);
}

function launchCall({ factory, from, params, value }) {
  return { to: factory, iface: FACTORY, fn: 'launch', args: [params], from, value };
}

async function quoteFirstBuy(rpc, { factory, from, params, value }) {
  const probe = { ...params, firstBuyMinOut: MaxUint256 };
  try {
    await rpc.call('eth_call', [txFor(launchCall({ factory, from, params: probe, value })), 'latest']);
  } catch (err) {
    const revert = decodeRevert(err.data);
    if (revert && revert.name === 'FirstBuySlippage') return BigInt(revert.args[0]);
    throw new LaunchSimulationError(revert ? revert.message : err.message, revert);
  }
  throw new Error('a first-buy probe with minOut = max did not revert; refusing to guess its output');
}

async function simulateLaunch(rpc, opts) {
  try {
    const r = await callView(rpc, launchCall(opts));
    return { token: getAddress(r[0]), poolId: r[1] };
  } catch (err) {
    const revert = err.revert || decodeRevert(err.data);
    throw new LaunchSimulationError(revert ? revert.message : err.message, revert);
  }
}

async function estimateLaunchGas(rpc, opts) {
  const est = BigInt(await rpc.call('eth_estimateGas', [txFor(launchCall(opts))]));
  return (est * 13n + 9n) / 10n;
}

function decodeLaunchReceipt(receipt, { factory, poolManager }) {
  let launched = null;
  let init = null;
  for (const log of receipt.logs || []) {
    const addr = getAddress(log.address);
    if (addr === getAddress(factory)) {
      try { const p = FACTORY.parseLog(log); if (p && p.name === 'TokenLaunched') launched = p; } catch {}
    } else if (addr === getAddress(poolManager)) {
      try { const p = POOL_MANAGER.parseLog(log); if (p && p.name === 'Initialize') init = p; } catch {}
    }
  }
  if (!launched) throw new Error('no TokenLaunched event in the launch receipt');
  const a = launched.args; // names per implementation-facts.md §1
  return {
    token: getAddress(a.token),
    poolId: a.poolId,
    creator: getAddress(a.creator),
    configId: Number(a.configId),
    feeRecipients: a.feeRecipients ? [...a.feeRecipients].map(getAddress) : [],
    firstBuyIn: BigInt(a.firstBuyIn ?? 0),
    firstBuyOut: BigInt(a.firstBuyOut ?? 0),
    key: init ? { currency0: getAddress(init.args.currency0), currency1: getAddress(init.args.currency1), fee: Number(init.args.fee), tickSpacing: Number(init.args.tickSpacing), hooks: getAddress(init.args.hooks) } : null,
  };
}

module.exports = {
  newSalt, predictTokenLocal, predictTokenOnChain, predictSplitterOnChain, poolKeyFor, poolIdOf,
  buildLaunchParams, encodeLaunch, launchValue, quoteFirstBuy, simulateLaunch, estimateLaunchGas,
  decodeLaunchReceipt, LaunchSimulationError, DYNAMIC_FEE, TICK_SPACING,
};
```

`toQuantity` is imported but only needed if you inline `txFor`. Delete the import if your linter or self-review flags it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS. In particular the LiquidV pool-id test and both facts vectors must pass; they prove the predictions match the live chain.

- [ ] **Step 5: Commit**

```bash
git add backend/src/montra/launch.js backend/src/montra/launch.test.js backend/test/fixtures
git commit -m "feat(montra): launch params, CREATE2/poolId predictions, first-buy quote, simulation and receipt decoding"
```

---

### Task 10: Trade builders, cumulative burst quoting and the anti-snipe window

**Files:**
- Create: `backend/src/montra/trade.js`, `backend/src/montra/trade.test.js`
- Create: `backend/src/montra/antisnipe.js`, `backend/src/montra/antisnipe.test.js`
- Modify: `backend/src/montra/errors.js` and `backend/src/montra/errors.test.js` (unwrap `UnexpectedRevert`, see Step 0)

**Interfaces:**
- Consumes: `LENS`, `ROUTER`, `ERC20`, `HYPE` (Task 6); `callView`, `callMany`, `latestBlock` (Task 8).
- **`quoteExactIn` lives on LaunchRouter, not LaunchLens** (facts §1: selector `0x9efe7d00`, `quoteExactIn(PoolKey key, bool zeroForOne, uint128 amountIn) returns (uint256)`). It is non-view, but `eth_call` it like a view. Every quote and burst plan takes the **router** address.

- [ ] **Step 0: Unwrap `UnexpectedRevert` in `decodeRevert` (test-first)**

`quoteExactIn` wraps inner reverts as `UnexpectedRevert(bytes reason)` (`0xc47bc67c`); `PoolNotInitialized` arrives as `UnexpectedRevert(0x486aa307)`. Facts §8 also names `UnexpectedRevertBytes`. In `errors.test.js`, add:
```js
test('decodeRevert unwraps UnexpectedRevert layers to the inner error', () => {
  const inner = ALL_ERRORS.encodeErrorResult('PoolNotInitialized', []);
  const wrapped = ALL_ERRORS.encodeErrorResult('UnexpectedRevert', [inner]);
  const r = decodeRevert(wrapped);
  assert.equal(r.name, 'PoolNotInitialized');
  assert.equal(explainRefusal(new RpcError({ code: 3, message: 'execution reverted', data: wrapped })).revert.name, 'PoolNotInitialized');
});
```
Check `PoolNotInitialized`'s inputs in facts §1. If it takes arguments, encode them. Then, in `decodeRevert`, loop at most 4 times: while the parsed name is `UnexpectedRevert` or `UnexpectedRevertBytes`, re-parse `args[0]`. Return the innermost decodable error, or the wrapper itself when the inner bytes don't decode. Run `node --test src/montra/errors.test.js`: expect RED before the change and GREEN after.
- Produces:
  - **Pool reads:**
    - `tokenView(rpc, lens, token)` → `{ key, quoteIsCurrency0: boolean, quote, raw }`;
    - `quoteExactIn(rpc, router, { key, zeroForOne, amountIn, blockTag })` → `bigint` amount out.
  - **Burst quoting:** `planBurst(rpc, router, { key, zeroForOne, amounts: bigint[], slippageBps, blockTag })` → `[{ amountIn, expectedOut, minOut }]`, quoted cumulatively at one block.
  - **Transaction builders:** each returns `{ to, data, value }`, so the sender only adds the gas limit.
    - `buildBuy({ router, key, quoteIsCurrency0, quote, amountIn, minOut, recipient, deadline })`: on a HYPE quote `value = amountIn`, otherwise `value = 0n`;
    - `buildSell({ router, key, quoteIsCurrency0, amountIn, minOut, recipient, deadline })`: `value = 0n`;
    - `buildApprove({ token, spender, amount = MaxUint256 })`;
    - `buildTransfer({ token, to, amount })`;
    - `buildHypeTransfer({ to, amount })` → `{ to, data: '0x', value: amount }`.
  - **Swap direction:** `buyDirection(quoteIsCurrency0) = quoteIsCurrency0`, `sellDirection(quoteIsCurrency0) = !quoteIsCurrency0`.
  - **Gas limits:** `GAS = { hypeTransfer: 21000n, approve: 100000n, swapCap: 350000n }`. A quote approval from zero measured 57,181 gas, and an ERC-20-quote buy 233,266 (facts §7). Only gas actually used is charged.
  - **Anti-snipe:**
    - `buyWindow(rpc, lens, hook, poolId)` → `{ active: boolean, endsAt: number | null, nowPips: number }`;
    - `waitForWindowEnd({ rpc, lens, hook, poolId, sleep, onTick })` → resolves once the latest block time is ≥ `endsAt`.
    - `buyFeeSchedule` lives on **LaunchLens**, not the hook (facts §1).

The `swapExactIn` tuple order is `[key, zeroForOne, amountIn, minOut, recipient, deadline]` (trading-and-sending.md, the implementation notes). Check it against facts §1. The `tokenView` field names, the `quoteExactIn` return position and the hook's window reads come from facts §1 as well.

- [ ] **Step 1: Write the failing tests**

`backend/src/montra/trade.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./trade');
const { LENS, ROUTER, ERC20, HYPE } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const LENS_ADDR = '0x0000000000000000000000000000000000000f02';
const ROUTER_ADDR = '0x0000000000000000000000000000000000000f03';
const TOKEN = '0x00000000000000000000000000000000000000d1';
const KEY = { currency0: HYPE, currency1: TOKEN, fee: 0x800000, tickSpacing: 200, hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' };

// A toy curve: out = in * 1000 / (1 + in / 1e18), decreasing marginal output.
const curve = (amountIn) => (amountIn * 1000n * 10n ** 18n) / (10n ** 18n + amountIn);

function lensRpc() {
  return fakeRpc({ eth_call: ethCallHandler({ [ROUTER_ADDR]: { iface: ROUTER, fns: {
    quoteExactIn: (args) => resultFor('quoteExactIn', curve(BigInt(args[2]))),
  } } }) });
}
function resultFor(fn, amountOut) {
  // Fill the real outputs: amountOut in the position facts §1 names, zeros elsewhere.
  const outs = ROUTER.getFunction(fn).outputs;
  return outs.map((o, i) => (i === 0 ? amountOut : o.baseType === 'bool' ? false : 0n));
}

test('quoteExactIn passes key, direction and amount', async () => {
  const rpc = lensRpc();
  assert.equal(await T.quoteExactIn(rpc, ROUTER_ADDR, { key: KEY, zeroForOne: true, amountIn: 10n ** 18n }), curve(10n ** 18n));
});

test('planBurst prices buy k as quote(S_k) - quote(S_{k-1}) at one block', async () => {
  const rpc = lensRpc();
  const amounts = [10n ** 17n, 2n * 10n ** 17n, 10n ** 17n];
  const plan = await T.planBurst(rpc, ROUTER_ADDR, { key: KEY, zeroForOne: true, amounts, slippageBps: 100, blockTag: '0x10' });
  const S = [0n, 10n ** 17n, 3n * 10n ** 17n, 4n * 10n ** 17n];
  plan.forEach((p, k) => {
    assert.equal(p.amountIn, amounts[k]);
    assert.equal(p.expectedOut, curve(S[k + 1]) - curve(S[k]));
    assert.equal(p.minOut, (p.expectedOut * 9900n) / 10000n);
  });
  assert.ok(rpc.calls.every((c) => c.method !== 'eth_call' || c.params[1] === '0x10'));
});

test('buy on HYPE carries value = amountIn exactly; sell and ERC-20 buy carry 0', () => {
  const buy = T.buildBuy({ router: ROUTER_ADDR, key: KEY, quoteIsCurrency0: true, quote: HYPE, amountIn: 7n, minOut: 1n, recipient: TOKEN, deadline: 100 });
  assert.equal(buy.value, 7n);
  const args = ROUTER.decodeFunctionData('swapExactIn', buy.data)[0];
  assert.equal(args.zeroForOne ?? args[1], true);
  const sell = T.buildSell({ router: ROUTER_ADDR, key: KEY, quoteIsCurrency0: true, amountIn: 5n, minOut: 1n, recipient: TOKEN, deadline: 100 });
  assert.equal(sell.value, 0n);
  assert.equal((ROUTER.decodeFunctionData('swapExactIn', sell.data)[0]).zeroForOne ?? false, false);
  const erc = T.buildBuy({ router: ROUTER_ADDR, key: KEY, quoteIsCurrency0: false, quote: '0x00000000000000000000000000000000000000aa', amountIn: 7n, minOut: 1n, recipient: TOKEN, deadline: 100 });
  assert.equal(erc.value, 0n);
});

test('approve, ERC-20 transfer and HYPE transfer', () => {
  const a = T.buildApprove({ token: TOKEN, spender: ROUTER_ADDR });
  assert.equal(ERC20.decodeFunctionData('approve', a.data)[1], 2n ** 256n - 1n);
  const t = T.buildTransfer({ token: TOKEN, to: ROUTER_ADDR, amount: 9n });
  assert.equal(ERC20.decodeFunctionData('transfer', t.data)[1], 9n);
  assert.deepEqual(T.buildHypeTransfer({ to: TOKEN, amount: 3n }), { to: TOKEN, data: '0x', value: 3n });
});
```

Add a `tokenView` test with a fake `LENS.tokenView` result built from the real output tuple, as in Task 8's `encodeConfig`, and assert `key` and `quoteIsCurrency0`.

`backend/src/montra/antisnipe.test.js`: fake `LaunchLens.buyFeeSchedule(hook, poolId)` (facts §1) to return `endsAt` 1,000. Fake `eth_getBlockByNumber` to return timestamps 990, 995, then 1,001 on successive calls. Assert that `waitForWindowEnd` resolves only after the third call, and that `onTick` was called with the remaining seconds (10, 5). Add one case where the window is not active: it resolves at once.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/montra/trade.test.js src/montra/antisnipe.test.js`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement `backend/src/montra/trade.js`**

```js
'use strict';
const { getAddress, MaxUint256 } = require('ethers');
const { LENS, ROUTER, ERC20, HYPE } = require('./abi');
const { callView, callMany } = require('./call');

const GAS = { hypeTransfer: 21000n, approve: 100000n, swapCap: 350000n };

const keyTuple = (k) => [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks];
const buyDirection = (quoteIsCurrency0) => Boolean(quoteIsCurrency0);
const sellDirection = (quoteIsCurrency0) => !quoteIsCurrency0;

async function tokenView(rpc, lens, token) {
  const [v] = await callView(rpc, { to: lens, iface: LENS, fn: 'tokenView', args: [token] });
  // Field names per implementation-facts.md §1.
  const k = v.key;
  const key = { currency0: getAddress(k.currency0), currency1: getAddress(k.currency1), fee: Number(k.fee), tickSpacing: Number(k.tickSpacing), hooks: getAddress(k.hooks) };
  const quoteIsCurrency0 = Boolean(v.config.quoteIsCurrency0);
  return { key, quoteIsCurrency0, quote: quoteIsCurrency0 ? key.currency0 : key.currency1, raw: v };
}

async function quoteExactIn(rpc, router, { key, zeroForOne, amountIn, blockTag = 'latest' }) {
  const r = await callView(rpc, { to: router, iface: ROUTER, fn: 'quoteExactIn', args: [keyTuple(key), zeroForOne, amountIn], blockTag });
  return BigInt(r[0]);
}

async function planBurst(rpc, router, { key, zeroForOne, amounts, slippageBps, blockTag = 'latest' }) {
  const cumulative = [];
  let s = 0n;
  for (const a of amounts) { s += a; cumulative.push(s); }
  const quotes = await callMany(rpc, cumulative.map((amountIn) => ({ to: router, iface: ROUTER, fn: 'quoteExactIn', args: [keyTuple(key), zeroForOne, amountIn] })), { blockTag });
  let prev = 0n;
  return amounts.map((amountIn, k) => {
    const q = BigInt(quotes[k][0]);
    const expectedOut = q - prev;
    prev = q;
    return { amountIn, expectedOut, minOut: (expectedOut * BigInt(10000 - slippageBps)) / 10000n };
  });
}

function swap({ router, key, zeroForOne, amountIn, minOut, recipient, deadline, value }) {
  return { to: router, data: ROUTER.encodeFunctionData('swapExactIn', [[keyTuple(key), zeroForOne, amountIn, minOut, recipient, deadline]]), value };
}

function buildBuy({ router, key, quoteIsCurrency0, quote, amountIn, minOut, recipient, deadline }) {
  const native = getAddress(quote) === HYPE;
  return swap({ router, key, zeroForOne: buyDirection(quoteIsCurrency0), amountIn, minOut, recipient, deadline, value: native ? amountIn : 0n });
}

function buildSell({ router, key, quoteIsCurrency0, amountIn, minOut, recipient, deadline }) {
  return swap({ router, key, zeroForOne: sellDirection(quoteIsCurrency0), amountIn, minOut, recipient, deadline, value: 0n });
}

const buildApprove = ({ token, spender, amount = MaxUint256 }) => ({ to: token, data: ERC20.encodeFunctionData('approve', [spender, amount]), value: 0n });
const buildTransfer = ({ token, to, amount }) => ({ to: token, data: ERC20.encodeFunctionData('transfer', [to, amount]), value: 0n });
const buildHypeTransfer = ({ to, amount }) => ({ to, data: '0x', value: amount });

module.exports = { GAS, tokenView, quoteExactIn, planBurst, buildBuy, buildSell, buildApprove, buildTransfer, buildHypeTransfer, buyDirection, sellDirection, keyTuple };
```

The fake quote tests pass `args[2]` as the amount, so `quoteExactIn`'s argument order must be `[key, zeroForOne, amountIn]`, as facts §1 confirms. The quote fake is registered on `ROUTER_ADDR` with `iface: ROUTER`. In the test file, drop the now-unused `LENS_ADDR` unless the `tokenView` test needs it: `tokenView` is on the lens.

- [ ] **Step 4: Implement `backend/src/montra/antisnipe.js`**

```js
'use strict';
const { LENS } = require('./abi');
const { callView, latestBlock } = require('./call');

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// LaunchLens.buyFeeSchedule(hook, poolId) returns
// (uint24 startPips, uint24 endPips, uint40 startsAt, uint40 endsAt, uint24 nowPips)
// (implementation-facts.md §1). A pool with no window answers all zeros.
async function buyWindow(rpc, lens, hook, poolId) {
  const r = await callView(rpc, { to: lens, iface: LENS, fn: 'buyFeeSchedule', args: [hook, poolId] });
  const endsAt = Number(r.endsAt);
  const t = (await latestBlock(rpc)).timestamp;
  return { active: endsAt > t, endsAt: endsAt > 0 ? endsAt : null, nowPips: Number(r.nowPips) };
}

async function waitForWindowEnd({ rpc, lens, hook, poolId, sleep = defaultSleep, onTick = () => {}, pollMs = 1000 }) {
  const { endsAt } = await buyWindow(rpc, lens, hook, poolId);
  if (!endsAt) return;
  for (;;) {
    const t = (await latestBlock(rpc)).timestamp;
    if (t >= endsAt) return;
    onTick(endsAt - t);
    await sleep(pollMs);
  }
}

module.exports = { buyWindow, waitForWindowEnd };
```

`buyWindow` reads the latest block once more. In the antisnipe test, provide the block-timestamp sequence to match: the first call answers `buyWindow`, and the following calls answer the loop.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/montra/trade.js backend/src/montra/trade.test.js backend/src/montra/antisnipe.js backend/src/montra/antisnipe.test.js
git commit -m "feat(montra): buy/sell/approve/transfer builders, cumulative burst quoting and the anti-snipe wait"
```

---

### Task 11: The Montra metadata client

**Files:**
- Create: `backend/src/montra/metadata.js`, `backend/src/montra/metadata.test.js`

**Interfaces:**
- Consumes: nothing from earlier tasks; it uses `fetch`.
- Produces: `createMetadataClient({ baseUrl, fetchImpl = fetch })` → `{ uploadImage(bytes: Buffer, contentType) → { id, url, uri }, uploadDocument({ name, symbol, description, image, links }) → { uri } }`. Each throws `MetadataError` (`.status`, `.body`) on a non-2xx response.

The exact request shapes (headers, body field names, the link keys) and the example responses are in `implementation-facts.md` §6. Use those, and mirror them in the test.

- [ ] **Step 1: Write the failing tests**

`backend/src/montra/metadata.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMetadataClient, MetadataError } = require('./metadata');
const { fakeFetch } = require('../../test/helpers/fakeFetch');

const BASE = 'https://api.montramarkets.xyz';

test('uploads raw image bytes with their content type', async () => {
  const f = fakeFetch([(url, init) => (url === `${BASE}/api/metadata/image` ? { json: { id: 'abc', url: 'https://x/abc', uri: 'ipfs://bafyimg' } } : undefined)]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  const out = await m.uploadImage(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png');
  assert.equal(out.uri, 'ipfs://bafyimg');
  assert.equal(f.seen[0].init.method, 'POST');
  assert.equal(f.seen[0].init.headers['content-type'], 'image/png');
});

test('uploads the document as JSON and returns its uri', async () => {
  const f = fakeFetch([(url, init) => (url === `${BASE}/api/metadata` ? { json: { uri: 'ipfs://bafydoc' } } : undefined)]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  const out = await m.uploadDocument({ name: 'T', symbol: 'T', description: '', image: 'ipfs://bafyimg', links: { website: 'https://t.xyz' } });
  assert.equal(out.uri, 'ipfs://bafydoc');
  const body = JSON.parse(f.seen[0].init.body);
  assert.equal(body.image, 'ipfs://bafyimg');
});

test('a 429 or 4xx becomes MetadataError with the status', async () => {
  const f = fakeFetch([() => ({ status: 429, json: { error: 'too many' } })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadImage(Buffer.from([1]), 'image/png'), (e) => e instanceof MetadataError && e.status === 429);
});

test('refuses images over 2 MB and unknown types before any network call', async () => {
  const f = fakeFetch([]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadImage(Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png'), /2 MB/);
  await assert.rejects(m.uploadImage(Buffer.from([1]), 'image/svg+xml'), /PNG, JPEG, WebP or GIF/);
  assert.equal(f.seen.length, 0);
});
```

Adjust the document body's field names (for example whether links are nested or flat) to facts §6 in both the test and the client.

- [ ] **Step 2: Run them to verify they fail, then implement `backend/src/montra/metadata.js`**

Run: `cd backend && node --test src/montra/metadata.test.js`. Expected: FAIL (module missing).

```js
'use strict';

// Montra's public, keyless metadata API (docs 792-824). The URIs it returns are
// content hashes, so identical input always yields the identical URI.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGE = 2 * 1024 * 1024;

class MetadataError extends Error {
  constructor(message, { status, body } = {}) { super(message); this.name = 'MetadataError'; this.status = status; this.body = body; }
}

function createMetadataClient({ baseUrl, fetchImpl = globalThis.fetch }) {
  async function post(path, init) {
    const res = await fetchImpl(`${baseUrl}${path}`, { method: 'POST', ...init });
    let body;
    try { body = await res.json(); } catch { body = undefined; }
    if (!res.ok) throw new MetadataError(`Montra metadata ${path} answered ${res.status}`, { status: res.status, body });
    return body;
  }

  async function uploadImage(bytes, contentType) {
    if (!IMAGE_TYPES.has(contentType)) throw new MetadataError('The logo must be PNG, JPEG, WebP or GIF.');
    if (bytes.length > MAX_IMAGE) throw new MetadataError('The logo must be 2 MB or smaller.');
    const body = await post('/api/metadata/image', { headers: { 'content-type': contentType }, body: bytes });
    return { id: body.id, url: body.url, uri: body.uri };
  }

  async function uploadDocument({ name, symbol, description, image, links }) {
    const body = await post('/api/metadata', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, symbol, description, image, links }),
    });
    return { uri: body.uri };
  }

  return { uploadImage, uploadDocument };
}

module.exports = { createMetadataClient, MetadataError };
```

Run the tests again. Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add backend/src/montra/metadata.js backend/src/montra/metadata.test.js
git commit -m "feat(montra): metadata client for Montra's logo and document upload"
```

---

### Task 12: Shared validators (browser-safe)

**Files:**
- Create: `shared/inputLimits.js`, `shared/feeRoute.js`, `shared/units.js`, `shared/supplyShare.js`
- Test: `shared/inputLimits.test.js`, `shared/feeRoute.test.js`, `shared/units.test.js`, `shared/supplyShare.test.js`
- Delete: `shared/.gitkeep`

**Interfaces:**
- Produces, all CommonJS with no `require`:
  - **`inputLimits`:**
    - `LIMITS`;
    - `IMAGE_TYPES`;
    - `validateLaunchInput({ name, symbol, description, socials, supplyTokens })` → `string[]` of plain sentences, empty when valid;
    - `validateImage({ bytes, type, width, height })` → `string[]`.
  - **`feeRoute`:**
    - `HOLDERS`, `DEAD`, `ZERO`;
    - `routeFor(choice)` → `{ recipients: string[], shares: number[] }`, where `choice` is `{ kind: 'dev' } | { kind: 'address', address } | { kind: 'holders' } | { kind: 'split', slots: [{ address /* or 'HOLDERS' */, share }] }`;
    - `validateFeeRoute({ recipients, shares })` → `string[]`;
    - `locksFee(route)` → `boolean`.
  - **`units`:**
    - `parseUnits(text, decimals)` → `bigint` (throws on bad input);
    - `formatUnits(value, decimals, maxFraction = 6)` → `string`;
    - `isAddress(text)` → `boolean`.
  - **`supplyShare`:**
    - `pctOfSupply(tokens: bigint, supply: bigint)` → `number`, two decimals;
    - `capFirstBuyTokens(supply, pct)` → `bigint`.

- [ ] **Step 1: Write the failing tests**

`shared/feeRoute.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { routeFor, validateFeeRoute, locksFee, HOLDERS, DEAD, ZERO } = require('./feeRoute');

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';

test('the four shapes', () => {
  assert.deepEqual(routeFor({ kind: 'dev' }), { recipients: [], shares: [] });
  assert.deepEqual(routeFor({ kind: 'address', address: A }), { recipients: [A], shares: [10000] });
  assert.deepEqual(routeFor({ kind: 'holders' }), { recipients: [HOLDERS], shares: [10000] });
  assert.deepEqual(routeFor({ kind: 'split', slots: [{ address: 'HOLDERS', share: 8000 }, { address: A, share: 2000 }] }), { recipients: [HOLDERS, A], shares: [8000, 2000] });
});

test('valid routes pass', () => {
  for (const r of [routeFor({ kind: 'dev' }), routeFor({ kind: 'address', address: A }), routeFor({ kind: 'holders' }), { recipients: [HOLDERS, A, B], shares: [5000, 3000, 2000] }]) {
    assert.deepEqual(validateFeeRoute(r), []);
  }
});

test('money-losing and malformed routes are refused', () => {
  assert.match(validateFeeRoute({ recipients: [ZERO], shares: [10000] }).join(), /zero address/);
  assert.match(validateFeeRoute({ recipients: [DEAD], shares: [10000] }).join(), /dead/i);
  assert.match(validateFeeRoute({ recipients: [A, A], shares: [5000, 5000] }).join(), /twice/);
  assert.match(validateFeeRoute({ recipients: [A, B], shares: [5000, 4000] }).join(), /10,000/);
  assert.match(validateFeeRoute({ recipients: [A, B], shares: [10000, 0] }).join(), /above 0/);
  assert.match(validateFeeRoute({ recipients: [A, B, HOLDERS, '0x3333333333333333333333333333333333333333', '0x4444444444444444444444444444444444444444'], shares: [2000, 2000, 2000, 2000, 2000] }).join(), /at most 4/);
  assert.match(validateFeeRoute({ recipients: ['0x12'], shares: [10000] }).join(), /not an address/);
  assert.match(validateFeeRoute({ recipients: [A], shares: [5000] }).join(), /10,000/);
});

test('holders and splits lock the fee', () => {
  assert.equal(locksFee(routeFor({ kind: 'dev' })), false);
  assert.equal(locksFee(routeFor({ kind: 'address', address: A })), false);
  assert.equal(locksFee(routeFor({ kind: 'holders' })), true);
  assert.equal(locksFee({ recipients: [A, B], shares: [5000, 5000] }), true);
});
```

`shared/inputLimits.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateLaunchInput, validateImage, LIMITS } = require('./inputLimits');

const ok = { name: 'Token', symbol: 'TKN', description: '', socials: {}, supplyTokens: '' };

test('a minimal launch is valid', () => assert.deepEqual(validateLaunchInput(ok), []));

test('name, symbol and description limits', () => {
  assert.match(validateLaunchInput({ ...ok, name: '' }).join(), /name/i);
  assert.match(validateLaunchInput({ ...ok, name: 'x'.repeat(LIMITS.nameChars + 1) }).join(), /48/);
  assert.match(validateLaunchInput({ ...ok, symbol: 'x'.repeat(17) }).join(), /16/);
  assert.match(validateLaunchInput({ ...ok, description: 'x'.repeat(601) }).join(), /600/);
  assert.match(validateLaunchInput({ ...ok, description: 'é'.repeat(601 / 2 + 300) }).join(), /1,200 bytes|600/);
});

test('links must be http(s) and within 256 characters', () => {
  assert.match(validateLaunchInput({ ...ok, socials: { website: 'javascript:alert(1)' } }).join(), /http/);
  assert.match(validateLaunchInput({ ...ok, socials: { twitter: 'https://x.com/' + 'a'.repeat(260) } }).join(), /256/);
  assert.deepEqual(validateLaunchInput({ ...ok, socials: { telegram: 'https://t.me/x' } }), []);
});

test('supply is empty (default) or a whole number from 1e9 to 1e15', () => {
  assert.deepEqual(validateLaunchInput({ ...ok, supplyTokens: '1000000000' }), []);
  assert.match(validateLaunchInput({ ...ok, supplyTokens: '999' }).join(), /supply/i);
  assert.match(validateLaunchInput({ ...ok, supplyTokens: '1.5e9' }).join(), /whole/i);
});

test('image type, size and dimensions', () => {
  assert.deepEqual(validateImage({ bytes: 1000, type: 'image/png', width: 64, height: 64 }), []);
  assert.match(validateImage({ bytes: 1000, type: 'image/svg+xml', width: 64, height: 64 }).join(), /PNG/);
  assert.match(validateImage({ bytes: LIMITS.imageBytes + 1, type: 'image/png', width: 64, height: 64 }).join(), /2 MB/);
  assert.match(validateImage({ bytes: 1000, type: 'image/png', width: 63, height: 64 }).join(), /64/);
});
```

`shared/units.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUnits, formatUnits, isAddress } = require('./units');

test('parseUnits', () => {
  assert.equal(parseUnits('1', 18), 10n ** 18n);
  assert.equal(parseUnits('0.05', 18), 5n * 10n ** 16n);
  assert.equal(parseUnits('12.5', 6), 12_500_000n);
  assert.throws(() => parseUnits('1.0000001', 6), /decimals/);
  assert.throws(() => parseUnits('-1', 18), /number/);
  assert.throws(() => parseUnits('abc', 18), /number/);
});

test('formatUnits trims and caps the fraction', () => {
  assert.equal(formatUnits(10n ** 18n, 18), '1');
  assert.equal(formatUnits(1234567890000000000n, 18, 4), '1.2345');
  assert.equal(formatUnits(0n, 18), '0');
  assert.equal(formatUnits(5n, 18, 6), '0');
});

test('isAddress', () => {
  assert.equal(isAddress('0x1111111111111111111111111111111111111111'), true);
  assert.equal(isAddress('0x111'), false);
});
```

`shared/supplyShare.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pctOfSupply, capFirstBuyTokens } = require('./supplyShare');

test('percent of supply to two decimals', () => {
  assert.equal(pctOfSupply(22_884_051n * 10n ** 18n, 10n ** 27n), 2.29);
  assert.equal(pctOfSupply(0n, 10n ** 27n), 0);
});

test('first-buy cap in tokens', () => {
  assert.equal(capFirstBuyTokens(10n ** 27n, 10), 10n ** 26n);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test ../shared/*.test.js`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement**

`shared/units.js`:
```js
'use strict';
// No imports: this file also runs in the browser.

function parseUnits(text, decimals) {
  const s = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`"${text}" is not a number`);
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) throw new Error(`"${text}" has more than ${decimals} decimals`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

function formatUnits(value, decimals, maxFraction = 6) {
  const v = BigInt(value);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(decimals, '0').slice(0, maxFraction).replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

const isAddress = (text) => /^0x[0-9a-fA-F]{40}$/.test(String(text));

module.exports = { parseUnits, formatUnits, isAddress };
```

`shared/feeRoute.js`:
```js
'use strict';
// No imports: this file also runs in the browser.

const HOLDERS = '0x0000000000000000000000000000000000000001';
const DEAD = '0x000000000000000000000000000000000000dEaD';
const ZERO = '0x0000000000000000000000000000000000000000';
const isAddress = (t) => /^0x[0-9a-fA-F]{40}$/.test(String(t));
const norm = (a) => String(a).toLowerCase();

function routeFor(choice) {
  switch (choice.kind) {
    case 'dev': return { recipients: [], shares: [] };
    case 'address': return { recipients: [choice.address], shares: [10000] };
    case 'holders': return { recipients: [HOLDERS], shares: [10000] };
    case 'split': return {
      recipients: choice.slots.map((s) => (s.address === 'HOLDERS' ? HOLDERS : s.address)),
      shares: choice.slots.map((s) => Number(s.share)),
    };
    default: throw new Error(`unknown fee route "${choice.kind}"`);
  }
}

function validateFeeRoute({ recipients, shares }) {
  const errors = [];
  if (recipients.length === 0 && shares.length === 0) return errors; // the dev wallet
  if (recipients.length !== shares.length) errors.push('Each fee recipient needs one share.');
  if (recipients.length > 4) errors.push('A fee split has at most 4 recipients.');
  const seen = new Set();
  for (const r of recipients) {
    if (!isAddress(r)) { errors.push(`"${r}" is not an address.`); continue; }
    if (norm(r) === norm(ZERO)) errors.push('The zero address cannot receive fees.');
    if (norm(r) === norm(DEAD)) errors.push('0x…dEaD cannot receive fees: they would be lost.');
    if (seen.has(norm(r))) errors.push(`${r} appears twice.`);
    seen.add(norm(r));
  }
  if (shares.some((s) => !Number.isInteger(s) || s <= 0)) errors.push('Every share must be a whole number above 0.');
  if (shares.reduce((a, b) => a + b, 0) !== 10000) errors.push('Shares must add up to 10,000 (100%).');
  return errors;
}

function locksFee({ recipients }) {
  return recipients.length > 1 || (recipients.length === 1 && norm(recipients[0]) === norm(HOLDERS));
}

module.exports = { HOLDERS, DEAD, ZERO, routeFor, validateFeeRoute, locksFee };
```

`shared/inputLimits.js`:
```js
'use strict';
// No imports: this file also runs in the browser. Limits are Montra's site limits
// (docs/research/launch-path.md, implementation notes step 3).

const LIMITS = Object.freeze({ nameChars: 48, symbolChars: 16, descriptionChars: 600, descriptionBytes: 1200, linkChars: 256, linkBytes: 512, imageBytes: 2 * 1024 * 1024, imageMinPx: 64, supplyMin: 1e9, supplyMax: 1e15 });
const IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const LINK_KEYS = ['telegram', 'twitter', 'discord', 'website'];
const bytes = (s) => new TextEncoder().encode(s).length;

function validateLaunchInput({ name = '', symbol = '', description = '', socials = {}, supplyTokens = '' }) {
  const e = [];
  if (!name.trim()) e.push('The token needs a name.');
  if ([...name].length > LIMITS.nameChars) e.push(`The name may be at most ${LIMITS.nameChars} characters.`);
  if (!symbol.trim()) e.push('The token needs a symbol.');
  if ([...symbol].length > LIMITS.symbolChars) e.push(`The symbol may be at most ${LIMITS.symbolChars} characters.`);
  if ([...description].length > LIMITS.descriptionChars) e.push(`The description may be at most ${LIMITS.descriptionChars} characters.`);
  else if (bytes(description) > LIMITS.descriptionBytes) e.push('The description may be at most 1,200 bytes.');
  for (const k of LINK_KEYS) {
    const v = (socials[k] || '').trim();
    if (!v) continue;
    if (!/^https?:\/\//i.test(v)) e.push(`The ${k} link must start with http:// or https://.`);
    if ([...v].length > LIMITS.linkChars) e.push(`The ${k} link may be at most ${LIMITS.linkChars} characters.`);
    else if (bytes(v) > LIMITS.linkBytes) e.push(`The ${k} link may be at most ${LIMITS.linkBytes} bytes.`);
  }
  const sup = String(supplyTokens).trim();
  if (sup) {
    if (!/^\d+$/.test(sup)) e.push('Supply must be a whole number of tokens.');
    else if (Number(sup) < LIMITS.supplyMin || Number(sup) > LIMITS.supplyMax) e.push('Supply must be between 1,000,000,000 and 1,000,000,000,000,000 tokens.');
  }
  return e;
}

function validateImage({ bytes: size, type, width, height }) {
  const e = [];
  if (!IMAGE_TYPES.includes(type)) e.push('The logo must be PNG, JPEG, WebP or GIF.');
  if (size > LIMITS.imageBytes) e.push('The logo must be 2 MB or smaller.');
  if (width < LIMITS.imageMinPx || height < LIMITS.imageMinPx) e.push('The logo must be at least 64 × 64 pixels.');
  return e;
}

module.exports = { LIMITS, IMAGE_TYPES, validateLaunchInput, validateImage };
```

`shared/supplyShare.js`:
```js
'use strict';
// No imports: this file also runs in the browser.

function pctOfSupply(tokens, supply) {
  if (BigInt(supply) === 0n) return 0;
  return Number((BigInt(tokens) * 10000n) / BigInt(supply)) / 100;
}

const capFirstBuyTokens = (supply, pct) => (BigInt(supply) * BigInt(pct)) / 100n;

module.exports = { pctOfSupply, capFirstBuyTokens };
```

The `pctOfSupply` test expects 2.29 for 22,884,051 of 1e9 tokens (2.2884%). Integer division truncates to 2.28, so round instead: `Math.round(Number((tokens * 1_000_000n) / supply) / 100) / 100`. Implement it that way.

- [ ] **Step 4: Run the tests to verify they pass, then delete `shared/.gitkeep`**

Run: `cd backend && npm test`. Expected: PASS. The backend glob includes `../shared/*.test.js`.

- [ ] **Step 5: Commit**

```bash
git add shared
git commit -m "feat(shared): browser-safe launch input, fee-route, units and supply-share validators"
```

---

### Task 13: Persisted jobs and the job runner

**Files:**
- Create: `backend/src/jobs/store.js`, `backend/src/jobs/runner.js`, `backend/src/jobs/steps.js`
- Test: `backend/src/jobs/store.test.js`, `backend/src/jobs/runner.test.js`, `backend/src/jobs/steps.test.js`

**Interfaces:**
- Produces:
  - **`createJobStore({ dir, now = Date.now, newId })`** → `{ create(user, type, data) → Job, get(user, id) → Job | null, update(user, id, mutator) → Job, list(user, { type, limit = 50 }) → Job[] (newest first), markInterrupted() → Job[] }`.
    - `Job = { id, user, type, status, createdAt, updatedAt, data, steps: {}, log: [], error: null | string }`.
    - `status` is one of `'created' | 'planned' | 'running' | 'stopped' | 'needs-reconcile' | 'done' | 'failed'`.
    - Writes are atomic (temp file + rename) to `<dir>/<user>/<id>.json`.
  - **`createRunner({ store })`** → `{ start({ user, job, accounts, run }) → Job, stop(user, id), isRunning(id) }`.
    - `run` is `async (handle) → void`.
    - `handle = { id, user, get() → Job, update(mutator), shouldStop() → boolean, log(message) }`.
    - Account locks: starting a job whose `accounts` (signing addresses) overlap a running job throws `JobConflictError`.
  - **`stepPersist(handle, key)`** → an `async (rec) → void` that writes `{ status, hash, nonce, raw, blockNumber, gasUsed }` into `job.steps[key]`. Pass it as the sender's `persist`.
  - **`stepDone(job, key)`** → `boolean` (status `'mined'`).
  - **`pendingSteps(job)`** → `[{ key, raw, hash, nonce }]` for steps left `'signed'` or `'sent'`.

- [ ] **Step 1: Write the failing tests**

`backend/src/jobs/store.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createJobStore } = require('./store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-'));

test('create, get, update persist to disk', () => {
  const dir = tmp();
  let n = 0;
  const s = createJobStore({ dir, now: () => 1000 + n, newId: () => `j${++n}` });
  const j = s.create('alice', 'fund', { targets: [1] });
  assert.equal(j.status, 'created');
  s.update('alice', j.id, (job) => { job.status = 'running'; job.steps.a = { status: 'sent' }; });
  const again = createJobStore({ dir }).get('alice', j.id);
  assert.equal(again.status, 'running');
  assert.equal(again.steps.a.status, 'sent');
  assert.ok(fs.existsSync(path.join(dir, 'alice', `${j.id}.json`)));
});

test('users cannot read each other\'s jobs', () => {
  const s = createJobStore({ dir: tmp() });
  const j = s.create('alice', 'fund', {});
  assert.equal(s.get('bob', j.id), null);
});

test('list is newest first and filters by type', () => {
  let t = 0;
  const s = createJobStore({ dir: tmp(), now: () => ++t });
  s.create('u', 'fund', {}); s.create('u', 'sweep', {}); s.create('u', 'fund', {});
  const funds = s.list('u', { type: 'fund' });
  assert.equal(funds.length, 2);
  assert.ok(funds[0].createdAt > funds[1].createdAt);
});

test('markInterrupted turns running jobs into needs-reconcile', () => {
  const s = createJobStore({ dir: tmp() });
  const j = s.create('u', 'launch', {});
  s.update('u', j.id, (job) => { job.status = 'running'; });
  const hit = s.markInterrupted();
  assert.equal(hit.length, 1);
  assert.equal(s.get('u', j.id).status, 'needs-reconcile');
});

test('ids and users cannot escape the directory', () => {
  const s = createJobStore({ dir: tmp() });
  assert.throws(() => s.get('../x', 'a'), /invalid/);
  assert.throws(() => s.get('u', '../../etc'), /invalid/);
});
```

`backend/src/jobs/runner.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createJobStore } = require('./store');
const { createRunner, JobConflictError } = require('./runner');

const setup = () => { const store = createJobStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'run-')) }); return { store, runner: createRunner({ store }) }; };
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => setImmediate(r)); } throw new Error('timed out'); };

test('a job runs to done', async () => {
  const { store, runner } = setup();
  const job = store.create('u', 'fund', {});
  runner.start({ user: 'u', job, accounts: ['0xA'], run: async (h) => { h.update((j) => { j.steps.x = { status: 'mined' }; }); } });
  await until(() => store.get('u', job.id).status === 'done');
  assert.equal(store.get('u', job.id).steps.x.status, 'mined');
});

test('a throw marks failed with the message', async () => {
  const { store, runner } = setup();
  const job = store.create('u', 'fund', {});
  runner.start({ user: 'u', job, accounts: ['0xA'], run: async () => { throw new Error('boom'); } });
  await until(() => store.get('u', job.id).status === 'failed');
  assert.equal(store.get('u', job.id).error, 'boom');
});

test('stop is cooperative: shouldStop turns true and the job ends stopped', async () => {
  const { store, runner } = setup();
  const job = store.create('u', 'fund', {});
  let release;
  runner.start({ user: 'u', job, accounts: ['0xA'], run: async (h) => { await new Promise((r) => { release = r; }); if (h.shouldStop()) return; } });
  await until(() => release);
  runner.stop('u', job.id);
  release();
  await until(() => store.get('u', job.id).status === 'stopped');
});

test('two jobs sharing a signing account cannot run at once', async () => {
  const { store, runner } = setup();
  const a = store.create('u', 'fund', {});
  const b = store.create('u', 'sweep', {});
  let release;
  runner.start({ user: 'u', job: a, accounts: ['0xAbC'], run: () => new Promise((r) => { release = r; }) });
  assert.throws(() => runner.start({ user: 'u', job: b, accounts: ['0xabc'], run: async () => {} }), JobConflictError);
  await until(() => release); release();
  await until(() => !runner.isRunning(a.id));
  runner.start({ user: 'u', job: b, accounts: ['0xabc'], run: async () => {} });
});
```

`backend/src/jobs/steps.test.js`: test `stepPersist` against a fake handle. Assert that it keeps `hash`, `nonce`, `raw` and `status`, that it reduces a receipt to `blockNumber` / `gasUsed` (numbers), and that a later record merges over an earlier one. Test `stepDone`, and that `pendingSteps` returns only `'signed'` / `'sent'` steps that have a `raw`.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/jobs/*.test.js`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement**

`backend/src/jobs/store.js`:
```js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SAFE = /^[A-Za-z0-9_-]{1,64}$/;
const ACTIVE = new Set(['running']);

function createJobStore({ dir, now = Date.now, newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16) }) {
  function fileFor(user, id) {
    if (!SAFE.test(user) || !SAFE.test(id)) throw new Error('invalid job user or id');
    return path.join(dir, user, `${id}.json`);
  }
  function write(job) {
    const file = fileFor(job.user, job.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(job, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return job;
  }
  function get(user, id) {
    const file = fileFor(user, id);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  function create(user, type, data) {
    const t = now();
    return write({ id: newId(), user, type, status: 'created', createdAt: t, updatedAt: t, data, steps: {}, log: [], error: null });
  }
  function update(user, id, mutator) {
    const job = get(user, id);
    if (!job) throw new Error(`no job ${id}`);
    mutator(job);
    job.updatedAt = now();
    return write(job);
  }
  function list(user, { type, limit = 50 } = {}) {
    const d = path.join(dir, user);
    if (!SAFE.test(user) || !fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')))
      .filter((j) => !type || j.type === type)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }
  function markInterrupted() {
    if (!fs.existsSync(dir)) return [];
    const hit = [];
    for (const user of fs.readdirSync(dir)) {
      if (!SAFE.test(user)) continue;
      for (const j of list(user, { limit: Infinity })) {
        if (ACTIVE.has(j.status)) hit.push(update(user, j.id, (job) => { job.status = 'needs-reconcile'; job.log.push({ at: now(), message: 'The server restarted while this job ran; check it and press Resume.' }); }));
      }
    }
    return hit;
  }
  return { create, get, update, list, markInterrupted };
}

module.exports = { createJobStore };
```

`backend/src/jobs/runner.js`:
```js
'use strict';

class JobConflictError extends Error {
  constructor(message) { super(message); this.name = 'JobConflictError'; this.status = 409; }
}

function createRunner({ store, now = Date.now }) {
  const running = new Map(); // id -> { stop, accounts:Set }

  function lockedBy(accounts) {
    for (const [id, r] of running) for (const a of accounts) if (r.accounts.has(a)) return id;
    return null;
  }

  function start({ user, job, accounts, run }) {
    const accts = new Set(accounts.map((a) => a.toLowerCase()));
    const holder = lockedBy(accts);
    if (holder) throw new JobConflictError(`Another job (${holder}) is already sending from one of these wallets.`);
    const state = { stop: false, accounts: accts };
    running.set(job.id, state);
    const handle = {
      id: job.id,
      user,
      get: () => store.get(user, job.id),
      update: (mutator) => store.update(user, job.id, mutator),
      shouldStop: () => state.stop,
      log: (message) => store.update(user, job.id, (j) => { j.log.push({ at: now(), message }); }),
    };
    const started = store.update(user, job.id, (j) => { j.status = 'running'; j.error = null; });
    (async () => {
      try {
        await run(handle);
        store.update(user, job.id, (j) => { j.status = state.stop ? 'stopped' : 'done'; });
      } catch (err) {
        store.update(user, job.id, (j) => { j.status = state.stop ? 'stopped' : 'failed'; j.error = err.message; });
      } finally {
        running.delete(job.id);
      }
    })();
    return started;
  }

  function stop(user, id) {
    const r = running.get(id);
    if (r) r.stop = true;
    return Boolean(r);
  }

  return { start, stop, isRunning: (id) => running.has(id) };
}

module.exports = { createRunner, JobConflictError };
```

`backend/src/jobs/steps.js`:
```js
'use strict';

function stepPersist(handle, key) {
  return async (rec) => {
    handle.update((job) => {
      const prev = job.steps[key] || {};
      const next = { ...prev, status: rec.status, hash: rec.hash, nonce: rec.nonce, raw: rec.raw };
      if (rec.receipt) {
        next.blockNumber = Number(BigInt(rec.receipt.blockNumber ?? 0));
        next.gasUsed = Number(BigInt(rec.receipt.gasUsed ?? 0));
      }
      job.steps[key] = next;
    });
  };
}

const stepDone = (job, key) => Boolean(job.steps[key] && job.steps[key].status === 'mined');

function pendingSteps(job) {
  return Object.entries(job.steps)
    .filter(([, s]) => (s.status === 'signed' || s.status === 'sent') && s.raw)
    .map(([key, s]) => ({ key, raw: s.raw, hash: s.hash, nonce: s.nonce }));
}

module.exports = { stepPersist, stepDone, pendingSteps };
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/jobs
git commit -m "feat(jobs): persisted job records, cooperative runner with account locks, step bookkeeping"
```

---

### Task 14: Context, server, and the health / menu / wallets routes

**Files:**
- Create: `backend/src/context.js`, `backend/src/wallets/balances.js`, `backend/src/wallets/balances.test.js`
- Create: `backend/src/routes/health.js`, `backend/src/routes/montra.js`, `backend/src/routes/wallets.js` (trimmed copy, per the copy manifest)
- Create: `backend/server.js` (the skeleton, per the copy manifest), exporting `createApp(ctx)` and starting only when run directly
- Test: `backend/src/routes/routes.test.js`

**Interfaces:**
- Consumes: Tasks 2-13.
- Produces:
  - **`createContext({ config, fetchImpl, now, sleep })`** → `ctx = { config, read, sendRpc, scheduler, receipts, nonces, sender, jobs, runner, metadata, montra, now, sleep }`.
    - `read` is a read-only RPC on `config.readRpcUrl`.
    - `sendRpc` is `guardSends(createRpc(config.sendRpcUrl))`.
    - `nonces` use `sendRpc`, the node that holds the pending pool.
  - **`createApp(ctx)`** → an express app with `/api`, and JSON bigints serialized as decimal strings.
  - **`balancesOf(rpc, addresses, { tokens = [] })`** → `{ [address]: { hype: bigint, tokens: { [token]: bigint } } }` (batched).
  - **Routes:**
    - `GET /api/health` → `{ dryRun, chainId, addresses, rpc: { ok, sends, route, reason } }`;
    - `GET /api/montra/menu` → `{ quotes, tiers: number[], windows: number[], rows: Row[] }`;
    - `GET /api/wallets?quote=&token=` → `{ dev, wallets: [{ id, address, label, role, hype, quote?, token? }] }`, amounts as decimal strings;
    - `POST /api/wallets/generate | import`, `DELETE /api/wallets/:id`, `POST /api/wallets/export | backup`, as in the copied routes.
  - **Boot** (`node server.js`):
    1. `validateForBoot(config)`;
    2. `eth_chainId` must equal 99901;
    3. `ctx.jobs.markInterrupted()`;
    4. listen on `config.host:config.port`;
    5. serve `frontend/dist`.

- [ ] **Step 1: Write the failing tests**

`backend/src/wallets/balances.test.js`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { balancesOf } = require('./balances');
const { ERC20 } = require('../montra/abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';
const TOK = '0x00000000000000000000000000000000000000d1';

test('HYPE and token balances for many wallets in batched calls', async () => {
  const rpc = fakeRpc({
    eth_getBalance: ([addr]) => (addr === A ? '0x10' : '0x20'),
    eth_call: ethCallHandler({ [TOK]: { iface: ERC20, fns: { balanceOf: ([who]) => [who.toLowerCase() === A ? 5n : 7n] } } }),
  });
  const out = await balancesOf(rpc, [A, B], { tokens: [TOK] });
  assert.equal(out[A].hype, 16n);
  assert.equal(out[B].hype, 32n);
  assert.equal(out[A].tokens[TOK], 5n);
  assert.equal(out[B].tokens[TOK], 7n);
});
```

`backend/src/routes/routes.test.js` builds `createApp(ctx)` with a fake ctx and calls it over a real ephemeral port with `fetch`:
```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../server');

async function withServer(ctx, fn) {
  const app = createApp(ctx);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

const fakeCtx = (over = {}) => ({
  config: { dryRun: true, chainId: 99901, montraRegistry: '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7', sendRpcUrl: 'https://rpc.montramarkets.xyz', apiKey: 'k', maxWallets: 25 },
  montra: { addresses: async () => ({ factory: '0x0000000000000000000000000000000000000f01' }), menu: async () => [{ id: 0, quote: '0x0000000000000000000000000000000000000000', tierPct: 1, window: null, enabled: true }], quotes: async () => [{ address: '0x0000000000000000000000000000000000000000', symbol: 'HYPE', decimals: 18, native: true }] },
  rpcHealth: async () => ({ ok: true, sends: { enabled: true }, route: 'direct', reason: null }),
  ...over,
});

test('health reports dry run, chain, addresses and RPC health', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await (await fetch(`${base}/api/health`)).json();
    assert.equal(r.dryRun, true);
    assert.equal(r.chainId, 99901);
    assert.equal(r.addresses.factory, '0x0000000000000000000000000000000000000f01');
    assert.equal(r.rpc.route, 'direct');
  });
});

test('menu lists quotes, tiers and windows', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await (await fetch(`${base}/api/montra/menu`)).json();
    assert.deepEqual(r.tiers, [1]);
    assert.deepEqual(r.windows, [0]);
    assert.equal(r.quotes[0].symbol, 'HYPE');
  });
});

test('mutating wallet routes need the API key', async () => {
  await withServer(fakeCtx(), async (base) => {
    const r = await fetch(`${base}/api/wallets/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ count: 1, role: 'bundle' }) });
    assert.equal(r.status, 401);
  });
});
```

`rpcHealth` is a ctx function: `GET ${config.sendRpcUrl}/health`, reduced to `{ ok, sends, route, reason }`. Put it in `context.js`, and fake it here. Adapt the wallet-route test's ctx to whatever the copied `routes/wallets.js` needs (keystore per user via `keystoreFor(req.user.id)`), using a temp keystore path and a test passphrase as the copied keystore tests do.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/wallets/balances.test.js src/routes/routes.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement `balances.js`, `context.js`, the routes and `server.js`**

`backend/src/wallets/balances.js`:
```js
'use strict';
const { getAddress } = require('ethers');
const { ERC20 } = require('../montra/abi');
const { callMany } = require('../montra/call');

async function balancesOf(rpc, addresses, { tokens = [] } = {}) {
  const addrs = addresses.map(getAddress);
  const hype = await rpc.batch(addrs.map((a) => ({ method: 'eth_getBalance', params: [a, 'latest'] })));
  const calls = [];
  for (const t of tokens) for (const a of addrs) calls.push({ to: t, iface: ERC20, fn: 'balanceOf', args: [a] });
  const toks = calls.length ? await callMany(rpc, calls) : [];
  const out = {};
  addrs.forEach((a, i) => {
    if (hype[i].error) throw hype[i].error;
    out[a] = { hype: BigInt(hype[i].result), tokens: {} };
  });
  tokens.forEach((t, ti) => addrs.forEach((a, ai) => { out[a].tokens[t] = BigInt(toks[ti * addrs.length + ai][0]); }));
  return out;
}

module.exports = { balancesOf };
```

`backend/src/context.js`:
```js
'use strict';
const { createRpc } = require('./rpc/client');
const { guardSends } = require('./send/dryrun');
const { createScheduler } = require('./send/scheduler');
const { createReceipts } = require('./send/receipts');
const { createNonces } = require('./send/nonces');
const { createSender } = require('./send/sender');
const { createJobStore } = require('./jobs/store');
const { createRunner } = require('./jobs/runner');
const { createMetadataClient } = require('./montra/metadata');
const { createMontra } = require('./montra');

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createContext({ config, fetchImpl = globalThis.fetch, now = Date.now, sleep = defaultSleep }) {
  const read = createRpc({ url: config.readRpcUrl, fetchImpl, sleep, allowSend: false });
  const sendRpc = guardSends(createRpc({ url: config.sendRpcUrl, fetchImpl, sleep }), { dryRun: config.dryRun });
  const scheduler = createScheduler({ perMin: config.sendPerMin, gapMs: config.sendGapMs, approvalsPerMin: config.approvalsPerMin, transfersPerMin: config.transfersPerMin, now, sleep });
  const receipts = createReceipts({ rpc: read, intervalMs: config.receiptPollMs, timeoutMs: config.receiptTimeoutMs, sleep, now });
  const nonces = createNonces({ rpc: sendRpc });
  const sender = createSender({ rpc: sendRpc, feeRpc: read, scheduler, receipts, nonces, chainId: config.chainId, dryRun: config.dryRun, sleep });
  const jobs = createJobStore({ dir: config.jobsDir, now });
  const runner = createRunner({ store: jobs, now });
  const metadata = createMetadataClient({ baseUrl: config.montraApiUrl, fetchImpl });
  const montra = createMontra({ rpc: read, registry: config.montraRegistry, now });

  async function rpcHealth() {
    try {
      const res = await fetchImpl(`${config.sendRpcUrl.replace(/\/+$/, '')}/health`);
      const body = await res.json();
      return { ok: res.ok, sends: body.sends || null, route: (body.sends && body.sends.route) || body.route || null, reason: (body.sends && body.sends.reason) || null };
    } catch (err) {
      return { ok: false, sends: null, route: null, reason: err.message };
    }
  }

  return { config, read, sendRpc, scheduler, receipts, nonces, sender, jobs, runner, metadata, montra, rpcHealth, now, sleep, fetchImpl };
}

module.exports = { createContext };
```

Map the `/health` fields to the real shape in `implementation-facts.md` §5.

`backend/src/routes/health.js`:
```js
'use strict';
const express = require('express');

module.exports = function healthRoutes(ctx) {
  const r = express.Router();
  r.get('/health', async (req, res, next) => {
    try {
      const [addresses, rpc] = await Promise.all([ctx.montra.addresses().catch((e) => ({ error: e.message })), ctx.rpcHealth()]);
      res.json({ dryRun: ctx.config.dryRun, chainId: ctx.config.chainId, registry: ctx.config.montraRegistry, addresses, rpc });
    } catch (err) { next(err); }
  });
  return r;
};
```

`backend/src/routes/montra.js`:
```js
'use strict';
const express = require('express');

module.exports = function montraRoutes(ctx) {
  const r = express.Router();
  r.get('/montra/menu', async (req, res, next) => {
    try {
      const [rows, quotes] = await Promise.all([ctx.montra.menu(), ctx.montra.quotes()]);
      const enabled = rows.filter((x) => x.enabled);
      const tiers = [...new Set(enabled.map((x) => x.tierPct))].sort((a, b) => a - b);
      const windows = [...new Set(enabled.map((x) => (x.window ? x.window.seconds : 0)))].sort((a, b) => a - b);
      res.json({ quotes, tiers, windows, rows: enabled });
    } catch (err) { next(err); }
  });
  return r;
};
```

`backend/src/routes/wallets.js`: copy the handlers the copy manifest marks "keep" (list / generate / import / delete / export / backup) and nothing else.
- `GET /wallets` gains balances: read `?quote=` and `?token=` and call `balancesOf(ctx.read, …)`.
- Refuse `generate` / `import` past `config.maxWallets` bundle wallets.
- On import, refuse any address that has code: `eth_getCode` ≠ `0x`. On Elysium a 7702-delegated EOA shows `0xef0100…`; refuse it too, since type-4 and delegated senders are refused or misbehave.
- Every mutating route uses `requireApiKey`.

`backend/server.js`:
```js
'use strict';
const path = require('path');
const express = require('express');
const auth = require('./src/middleware/auth');

function createApp(ctx) {
  const app = express();
  app.set('json replacer', (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  app.use(express.json({ limit: '256kb' }));
  const api = express.Router();
  api.use(auth.identify);
  api.use(require('./src/routes/health')(ctx));
  api.use(require('./src/routes/montra')(ctx));
  api.use(require('./src/routes/wallets')(ctx));
  // Tasks 15-19 mount transfer, launch and sell here.
  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
  const dist = path.join(__dirname, '..', 'frontend', 'dist');
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (req, res, next) => res.sendFile(path.join(dist, 'index.html'), (err) => err && next()));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    res.status(err.status || 500).json({ error: err.message, revert: err.revert ? err.revert.name : undefined });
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
  if (interrupted.length) console.log(`${interrupted.length} job(s) were interrupted by a restart and need Resume`);
  const app = createApp(ctx);
  app.listen(config.port, config.host, () => console.log(`montra-launcher on http://${config.host}:${config.port} (DRY_RUN=${config.dryRun})`));
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { createApp };
```

In `routes.test.js`, the fake ctx needs `read` for `GET /wallets`. Provide a `fakeRpc` with `eth_getBalance`, or keep the wallet-route test to the 401 case, which never touches the chain.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 5: Smoke the server in dry run (read-only, against the live RPC)**

Run: `cd backend && node server.js`. In a second shell, run `curl -s http://127.0.0.1:3100/api/health` and `curl -s http://127.0.0.1:3100/api/montra/menu | head -c 400`.
Expected: `dryRun: true`, `chainId: 99901`, the live factory / router / lens addresses, and a menu whose tiers include 1, 2, 3, 5 and 10. Stop the server. This only reads.

- [ ] **Step 6: Commit**

```bash
git add backend/server.js backend/src/context.js backend/src/wallets/balances.js backend/src/wallets/balances.test.js backend/src/routes
git commit -m "feat(server): context wiring, health/menu/wallets routes and the boot checks"
```

---

### Task 15: The fund job, `runStep`, and the transfer routes

**Files:**
- Modify: `backend/src/jobs/steps.js` (add `meta`, `minedAt`, and `runStep`) and `backend/src/jobs/steps.test.js`
- Create: `backend/src/jobs/fund.js`, `backend/src/jobs/fund.test.js`
- Create: `backend/src/routes/jobView.js` (`publicJob`), `backend/src/routes/transfer.js`
- Test: `backend/src/routes/transfer.test.js`
- Modify: `backend/server.js` (mount `routes/transfer`)

**Interfaces:**
- Consumes:
  - `ctx.sender.send` / `resend` (Task 7);
  - `buildHypeTransfer`, `buildTransfer`, `buildApprove`, `GAS` (Task 10);
  - `ctx.runner`, `ctx.jobs` (Task 13);
  - `keystoreFor` (Task 3);
  - `parseUnits` (Task 12).
- Produces:
  - **`stepPersist(handle, key, meta = {})`** now merges `meta` (`{ kind, from }`) into the step, and sets `minedAt` (ms) when the status becomes `'mined'`.
  - **`runStep(ctx, handle, key, { wallet, tx, kind, priority = 1, reconcile })`** → `SendResult | { skipped: true, hash }`:
    - a step already `'mined'` is skipped;
    - a step left `'signed'` / `'sent'` with `raw` goes through `resend`;
    - otherwise it calls `send`.
  - **`clearStep(handle, key)`** deletes a step, so it can be re-signed (after a refused stale quote).
  - **`runFund(ctx, handle, { keystore })`**, the job body:
    - each target with its HYPE amount: step `hype:<walletId>`;
    - its quote amount: step `quote:<walletId>`;
    - then, when the quote is an ERC-20 and `approveQuote` is set, the wallet's own `approve(router, MaxUint256)` for the quote: step `approveQuote:<walletId>`.
  - **`publicJob(job)`** → the job with every step's `raw` removed. Signed transactions never leave the server.
  - **Routes:**
    - `POST /api/transfer/fund` with `{ quote, mode: 'exact'|'topup', approveQuote = true, targets: [{ walletId, hype, quote }] }` → `{ job }`;
    - `GET /api/transfer/fund/:id`;
    - `POST /api/transfer/fund/:id/stop | resume`;
    - `GET /api/transfer/budget` → `{ used, limit: 600 }`: the dev wallet's mined `transfer`/`approval` steps in the last 24 h.

- [ ] **Step 1: Extend `steps.js` with its tests first**

Add to `backend/src/jobs/steps.test.js`:
```js
test('runStep skips mined, resends pending, sends fresh', async () => {
  const calls = [];
  const ctx = { sender: {
    send: async (o) => { calls.push(['send', o.kind]); await o.persist({ status: 'mined', hash: '0xh', nonce: 1, raw: '0xr', receipt: { blockNumber: '0x1', gasUsed: '0x5208' } }); return { hash: '0xh' }; },
    resend: async (o) => { calls.push(['resend', o.raw]); return { hash: o.hash }; },
  } };
  const job = { steps: { done: { status: 'mined', hash: '0xa' }, half: { status: 'sent', raw: '0xraw', hash: '0xb', nonce: 3 } } };
  const handle = { get: () => job, update: (m) => m(job) };
  const wallet = { address: '0x00000000000000000000000000000000000000a1' };
  assert.deepEqual(await runStep(ctx, handle, 'done', { wallet, tx: {}, kind: 'transfer' }), { skipped: true, hash: '0xa' });
  await runStep(ctx, handle, 'half', { wallet, tx: {}, kind: 'transfer' });
  await runStep(ctx, handle, 'new', { wallet, tx: {}, kind: 'transfer' });
  assert.deepEqual(calls, [['resend', '0xraw'], ['send', 'transfer']]);
  assert.equal(job.steps.new.kind, 'transfer');
  assert.equal(job.steps.new.from, wallet.address);
  assert.ok(job.steps.new.minedAt > 0);
});

test('clearStep removes a step', () => {
  const job = { steps: { a: { status: 'signed' } } };
  clearStep({ update: (m) => m(job) }, 'a');
  assert.equal(job.steps.a, undefined);
});
```

Implement in `steps.js`:
```js
function stepPersist(handle, key, meta = {}) {
  return async (rec) => {
    handle.update((job) => {
      const prev = job.steps[key] || {};
      const next = { ...prev, ...meta, status: rec.status, hash: rec.hash, nonce: rec.nonce, raw: rec.raw };
      if (rec.receipt) {
        next.blockNumber = Number(BigInt(rec.receipt.blockNumber ?? 0));
        next.gasUsed = Number(BigInt(rec.receipt.gasUsed ?? 0));
      }
      if (rec.status === 'mined' && !prev.minedAt) next.minedAt = Date.now();
      job.steps[key] = next;
    });
  };
}

async function runStep(ctx, handle, key, { wallet, tx, kind = 'trade', priority = 1, reconcile }) {
  const s = handle.get().steps[key];
  if (s && s.status === 'mined') return { skipped: true, hash: s.hash };
  const persist = stepPersist(handle, key, { kind, from: wallet.address });
  if (s && (s.status === 'signed' || s.status === 'sent') && s.raw) {
    return ctx.sender.resend({ address: wallet.address, raw: s.raw, hash: s.hash, nonce: s.nonce, kind, priority, persist, reconcile });
  }
  return ctx.sender.send({ wallet, tx, kind, priority, persist, reconcile });
}

function clearStep(handle, key) { handle.update((job) => { delete job.steps[key]; }); }
```

Export `runStep` and `clearStep`. Run `node --test src/jobs/steps.test.js`. Expected: PASS.

- [ ] **Step 2: Write the failing fund-job tests**

`backend/src/jobs/fund.test.js` drives `runFund` with a fake `ctx`. `ctx.sender` records every `send`, and marks it mined through `persist`. `ctx.read` is a `fakeRpc` for balances and allowances, and `ctx.montra.addresses()` returns a fixed router. The `keystore` fake has `signer(id)` returning an ethers `Wallet` and `devWallet()`. Cover:
```js
// 1. exact mode: one HYPE transfer per target from the dev wallet, gasLimit 21000n, kind 'transfer', value = the amount.
// 2. topup mode: a target already holding 0.03 of a 0.05 target gets 0.02; one already at 0.05 gets nothing (step 'skipped').
// 3. ERC-20 quote: per target, a quote transfer(dev → wallet) then, signed BY THE WALLET, approve(router, MaxUint256) of the quote, kind 'approval';
//    the approval is skipped when the wallet's allowance to the router is already >= MaxUint256 / 2.
// 4. resume: a job whose 'hype:w1' step is already mined sends nothing for w1.
// 5. stop: when shouldStop() turns true after the first target, no later target is sent.
// 6. HYPE quote: no quote transfer and no approval steps at all.
```
Write each as its own `test(...)`, with explicit `assert` calls on the recorded sends. For example, case 1:
```js
test('exact mode sends each target its HYPE from the dev wallet', async () => {
  const { ctx, sends, handle, keystore } = fundSetup({ mode: 'exact', targets: [t('w1', '0.05'), t('w2', '0.10')] });
  await runFund(ctx, handle, { keystore });
  assert.deepEqual(sends.map((s) => [s.from, s.tx.to, s.tx.value, s.tx.gasLimit, s.kind]), [
    [DEV, W1, 5n * 10n ** 16n, 21000n, 'transfer'],
    [DEV, W2, 10n ** 17n, 21000n, 'transfer'],
  ]);
});
```
Put `fundSetup` and `t` in the test file, building `job.data` as `runFund` expects (see Step 3).

- [ ] **Step 3: Implement `backend/src/jobs/fund.js`**

```js
'use strict';
const { MaxUint256, getAddress } = require('ethers');
const { buildHypeTransfer, buildTransfer, buildApprove, GAS } = require('../montra/trade');
const { HYPE, ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { runStep } = require('./steps');

// job.data = { quote, mode: 'exact'|'topup', approveQuote, targets: [{ walletId, address, hypeWei, quoteWei }] }
async function runFund(ctx, handle, { keystore }) {
  const { quote, mode, approveQuote, targets } = handle.get().data;
  const isErc20 = getAddress(quote) !== HYPE;
  const dev = keystore.signer(keystore.devWallet().id);
  const { router } = await ctx.montra.addresses();

  for (const t of targets) {
    if (handle.shouldStop()) return;

    let hype = BigInt(t.hypeWei);
    if (mode === 'topup' && hype > 0n) {
      const bal = BigInt(await ctx.read.call('eth_getBalance', [t.address, 'latest']));
      hype = hype > bal ? hype - bal : 0n;
    }
    if (hype > 0n) {
      await runStep(ctx, handle, `hype:${t.walletId}`, { wallet: dev, kind: 'transfer', tx: { ...buildHypeTransfer({ to: t.address, amount: hype }), gasLimit: GAS.hypeTransfer } });
    }

    if (!isErc20) continue;
    let amt = BigInt(t.quoteWei || '0');
    if (mode === 'topup' && amt > 0n) {
      const [bal] = await callView(ctx.read, { to: quote, iface: ERC20, fn: 'balanceOf', args: [t.address] });
      amt = amt > bal ? amt - bal : 0n;
    }
    if (amt > 0n) {
      const tx = buildTransfer({ token: quote, to: t.address, amount: amt });
      const gas = BigInt(await ctx.read.call('eth_estimateGas', [{ from: dev.address, to: tx.to, data: tx.data }]));
      await runStep(ctx, handle, `quote:${t.walletId}`, { wallet: dev, kind: 'transfer', tx: { ...tx, gasLimit: (gas * 125n) / 100n } });
    }
    if (approveQuote) {
      const [allowance] = await callView(ctx.read, { to: quote, iface: ERC20, fn: 'allowance', args: [t.address, router] });
      if (allowance < MaxUint256 / 2n) {
        await runStep(ctx, handle, `approveQuote:${t.walletId}`, { wallet: keystore.signer(t.walletId), kind: 'approval', tx: { ...buildApprove({ token: quote, spender: router }), gasLimit: GAS.approve } });
      }
    }
  }
}

module.exports = { runFund };
```

The quote approval is signed by the target wallet, which needs HYPE for gas. The HYPE step for that wallet runs first in the same loop, and the sender waits for its receipt, so the HYPE has arrived before the approval is signed.

- [ ] **Step 4: Write the route tests, then implement `routes/jobView.js` and `routes/transfer.js`**

`backend/src/routes/transfer.test.js` (use `withServer` from Task 14's routes test, moved into `backend/test/helpers/server.js`):
- `POST /api/transfer/fund` without the API key → 401;
- with the key and valid targets → 200, with a `job.id` and `job.status` of `'running'`;
- a target `walletId` that is not a bundle wallet → 400 naming it;
- a non-numeric amount → 400;
- `GET /api/transfer/fund/:id` never contains a `raw` field anywhere (assert `JSON.stringify(body).includes('"raw"') === false`, after a fake run persisted a step with `raw`);
- `POST …/stop` → 200;
- `GET /api/transfer/budget` counts only the dev wallet's mined `transfer`/`approval` steps with `minedAt` inside 24 h.

`backend/src/routes/jobView.js`:
```js
'use strict';
function publicJob(job) {
  if (!job) return job;
  const steps = {};
  for (const [k, s] of Object.entries(job.steps || {})) { const { raw, ...rest } = s; steps[k] = rest; }
  return { ...job, steps };
}
module.exports = { publicJob };
```

`backend/src/routes/transfer.js`:
```js
'use strict';
const express = require('express');
const { getAddress } = require('ethers');
const { requireApiKey } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const { parseUnits } = require('../../../shared/units');
const { HYPE, ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { runFund } = require('../jobs/fund');
const { publicJob } = require('./jobView');

const DAY_MS = 24 * 60 * 60 * 1000;
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// A job planned or run in one mode never resumes in the other. A dry-run
// job resumed live would act on a plan that was only ever a preview.
// Export it from routes/jobView.js and use it in EVERY resume route
// (fund, sweep, launch, sell) and in POST /launch.
function assertSameMode(ctx, job) {
  if (Boolean(job.data && job.data.dryRun) !== Boolean(ctx.config.dryRun)) {
    throw Object.assign(new Error(`This job was created with DRY_RUN=${Boolean(job.data && job.data.dryRun)}; the server now runs DRY_RUN=${ctx.config.dryRun}. Start a new one.`), { status: 409 });
  }
}

async function quoteDecimals(ctx, quote) {
  if (getAddress(quote) === HYPE) return 18;
  const [d] = await callView(ctx.read, { to: quote, iface: ERC20, fn: 'decimals' });
  return Number(d);
}

module.exports = function transferRoutes(ctx) {
  const r = express.Router();
  const jobFor = (req, type) => {
    const job = ctx.jobs.get(req.user.id, req.params.id);
    if (!job || job.type !== type) throw Object.assign(new Error('no such job'), { status: 404 });
    return job;
  };
  const start = (req, job, accounts, run) => ctx.runner.start({ user: req.user.id, job, accounts, run });

  r.post('/transfer/fund', requireApiKey, async (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const { quote = HYPE, mode = 'exact', approveQuote = true, targets = [] } = req.body || {};
      if (!['exact', 'topup'].includes(mode)) throw badRequest('mode must be "exact" or "topup"');
      if (!targets.length) throw badRequest('no targets');
      const decimals = await quoteDecimals(ctx, quote);
      const bundle = new Map(ks.bundleWallets().map((w) => [w.id, w]));
      const parsed = targets.map((t) => {
        const w = bundle.get(t.walletId);
        if (!w) throw badRequest(`${t.walletId} is not one of your bundle wallets`);
        try {
          return { walletId: w.id, address: w.address, hypeWei: parseUnits(t.hype || '0', 18).toString(), quoteWei: parseUnits(t.quote || '0', decimals).toString() };
        } catch (e) { throw badRequest(`${w.label || w.address}: ${e.message}`); }
      });
      const dev = ks.devWallet();
      const job = ctx.jobs.create(req.user.id, 'fund', { quote: getAddress(quote), mode, approveQuote, targets: parsed, dryRun: ctx.config.dryRun });
      const started = start(req, job, [dev.address, ...parsed.map((p) => p.address)], (h) => runFund(ctx, h, { keystore: ks }));
      res.json({ job: publicJob(started) });
    } catch (err) { next(err); }
  });

  r.get('/transfer/fund/:id', (req, res, next) => { try { res.json({ job: publicJob(jobFor(req, 'fund')) }); } catch (e) { next(e); } });
  r.post('/transfer/fund/:id/stop', requireApiKey, (req, res, next) => { try { jobFor(req, 'fund'); ctx.runner.stop(req.user.id, req.params.id); res.json({ ok: true }); } catch (e) { next(e); } });
  r.post('/transfer/fund/:id/resume', requireApiKey, (req, res, next) => {
    try {
      const job = jobFor(req, 'fund');
      assertSameMode(ctx, job);
      const ks = keystoreFor(req.user.id);
      const started = start(req, job, [ks.devWallet().address, ...job.data.targets.map((t) => t.address)], (h) => runFund(ctx, h, { keystore: ks }));
      res.json({ job: publicJob(started) });
    } catch (e) { next(e); }
  });

  r.get('/transfer/budget', (req, res, next) => {
    try {
      const dev = keystoreFor(req.user.id).devWallet().address.toLowerCase();
      const since = ctx.now() - DAY_MS;
      let used = 0;
      for (const job of ctx.jobs.list(req.user.id, { limit: Infinity })) {
        for (const s of Object.values(job.steps || {})) {
          if (s.status === 'mined' && s.minedAt >= since && (s.kind === 'transfer' || s.kind === 'approval') && String(s.from).toLowerCase() === dev) used += 1;
        }
      }
      res.json({ used, limit: 600 });
    } catch (e) { next(e); }
  });

  return r;
};
```

Mount it in `server.js`: `api.use(require('./src/routes/transfer')(ctx));`. A `JobConflictError` carries `status: 409`, so the error handler already returns 409.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/jobs backend/src/routes backend/server.js backend/test/helpers
git commit -m "feat(transfer): resumable direct funding job (HYPE, quote, quote approvals) and its routes"
```

---

### Task 16: The sweep job

**Files:**
- Create: `backend/src/jobs/sweep.js`, `backend/src/jobs/sweep.test.js`
- Modify: `backend/src/routes/transfer.js` (sweep routes), `backend/src/routes/transfer.test.js`

**Interfaces:**
- Consumes: `runStep` (Task 15); `buildTransfer`, `GAS` (Task 10); `ERC20` (Task 6).
- Produces:
  - **`runSweep(ctx, handle, { keystore })`**, where `job.data = { walletIds, tokens: string[] }` (the launched token and/or the quote, in that order).
    - For each wallet: `token:<addr>:<walletId>` for each token with a non-zero balance.
    - Then `hype:<walletId>`, sending `balance − 21000 × maxFeePerGas` to the dev wallet at gas 21000. It is skipped when that is ≤ 0.
  - **Routes:** `POST /api/transfer/sweep` with `{ walletIds, token?, quote? }` → `{ job }`; `GET /api/transfer/sweep/:id`; `POST …/:id/stop | resume`.

- [ ] **Step 1: Write the failing tests**

`backend/src/jobs/sweep.test.js`, with fakes as in Task 15:
```js
// 1. order per wallet: every token transfer (to the dev wallet) before the HYPE sweep;
// 2. the HYPE sweep's tx is a function: given fees { maxFeePerGas: 10n }, value = balance - 21000n * 10n, gasLimit 21000n;
// 3. zero token balance -> no token step; HYPE balance below 21000 * maxFee -> 'hype' step absent and no send;
// 4. the HYPE balance is read AFTER the token steps (assert call order on ctx.read.calls);
// 5. stop between wallets.
```
For case 2, make the fake sender call `tx(fees)` with `{ maxFeePerGas: 10n, ... }` when `tx` is a function, as the real sender does. Assert the value that comes out.

- [ ] **Step 2: Implement `backend/src/jobs/sweep.js`**

```js
'use strict';
const { buildTransfer, GAS } = require('../montra/trade');
const { ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { runStep } = require('./steps');

async function runSweep(ctx, handle, { keystore }) {
  const { walletIds, tokens = [] } = handle.get().data;
  const dev = keystore.devWallet().address;
  for (const id of walletIds) {
    if (handle.shouldStop()) return;
    const wallet = keystore.signer(id);
    for (const token of tokens) {
      const [bal] = await callView(ctx.read, { to: token, iface: ERC20, fn: 'balanceOf', args: [wallet.address] });
      if (bal === 0n) continue;
      const tx = buildTransfer({ token, to: dev, amount: bal });
      const gas = BigInt(await ctx.read.call('eth_estimateGas', [{ from: wallet.address, to: tx.to, data: tx.data }]));
      await runStep(ctx, handle, `token:${token}:${id}`, { wallet, kind: 'transfer', tx: { ...tx, gasLimit: (gas * 125n) / 100n } });
    }
    const balance = BigInt(await ctx.read.call('eth_getBalance', [wallet.address, 'latest']));
    // The sender passes the exact fee fields it signs with, so the wallet ends at ~0 and never short.
    const sweepTx = (fees) => ({ to: dev, data: '0x', value: balance - GAS.hypeTransfer * fees.maxFeePerGas, gasLimit: GAS.hypeTransfer });
    const fees = await require('../send/fees').feeFields(ctx.read);
    if (balance - GAS.hypeTransfer * fees.maxFeePerGas <= 0n) continue;
    await runStep(ctx, handle, `hype:${id}`, { wallet, kind: 'transfer', tx: sweepTx });
  }
}

module.exports = { runSweep };
```

The value check reads the fee once to decide whether to skip. The sender reads it again when signing, and if the base fee rose in between, `value` could go negative. Guard inside `sweepTx`: if `value <= 0n`, throw `new Error('balance no longer covers gas')`. The job then fails with that message and can be resumed.

- [ ] **Step 3: Add the sweep routes, following the fund routes' pattern**

`POST /api/transfer/sweep`:
- `walletIds` must be bundle wallets; the dev wallet is never swept;
- before creating the job, `await assertNoPendingSends(ctx, req.user.id, accounts)` (from `jobs/pending.js`, Task 15). A new job never starts while an earlier job has a send from the same wallets that may still land; add a 409 route test for it;
- `tokens` = `[token, quote]`, filtered to present non-HYPE addresses;
- accounts = the wallets' addresses.

Add `GET`, `stop` and `resume` as for fund; resume calls `assertSameMode(ctx, job)` first. Add route tests: 401 without the key, 400 for an unknown wallet, 200 starting a job, and 409 resuming a dry-run sweep job on a live server.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/jobs/sweep.js backend/src/jobs/sweep.test.js backend/src/routes/transfer.js backend/src/routes/transfer.test.js
git commit -m "feat(transfer): sweep job (tokens first, then HYPE to ~0) and its routes"
```

---

### Task 17: Preflight, logo upload, and the launch routes (plan only)

**Files:**
- Create: `backend/src/jobs/preflight.js`, `backend/src/jobs/preflight.test.js`
- Create: `backend/src/routes/launch.js`, `backend/src/routes/launch.test.js`
- Modify: `backend/server.js` (mount `routes/launch`)

**Interfaces:**
- Consumes:
  - Tasks 8-12;
  - `keystoreFor` (Task 3);
  - `ctx.metadata`, `ctx.montra`, `ctx.read`, `ctx.rpcHealth`.
- Produces:
  - **`preflight(ctx, { keystore, input })`** → `Plan`. It never signs and never sends.
  - **Input:**
    ```
    input = { name, symbol, description, socials, logoURI, supplyTokens, quote, tierPct, windowSec,
              feeRoute /* shared/feeRoute choice */, firstBuy /* decimal string */,
              buys: [{ walletId, amount /* decimal string */ }], slippageBps, approveAfterBuy = true }
    ```
  - **The plan:**
    ```
    Plan = { ok: boolean, errors: string[], warnings: string[],
      row, addresses: { factory, router, lens, poolManager, hook, registry }, launchFee, quote: { address, symbol, decimals },
      salt, params /* LaunchParams, bigints as strings */, value, gasLimit, maxFeePerGas,
      predicted: { token, poolId, key, splitter|null }, locksFee,
      firstBuy: { amountIn, expectedOut, minOut, pctOfSupply }, supply,
      buys: [{ walletId, address, amountIn, expectedOut, pctOfSupply, estimate: boolean }], teamPct,
      needsFactoryApproval, window: null|{ seconds }, slippageBps, approveAfterBuy,
      cost: { hype, quote }, etaSeconds }
    ```
  - **Routes:**
    - `POST /api/launch/logo`: a raw image body, `content-type` image/* → `{ uri, url }`;
    - `POST /api/launch/preflight` → `{ planId, plan }` (422 with `plan.errors` when not ok), stored as a job of type `'launch'` with status `'planned'`.

The default supply when `supplyTokens` is empty comes from `implementation-facts.md` §3 (expected 1,000,000,000 tokens = `10n ** 27n` wei). Define it as `DEFAULT_SUPPLY` in `preflight.js`, with a comment citing the facts sheet.

- [ ] **Step 1: Write the failing tests**

`backend/src/jobs/preflight.test.js` drives `preflight` with a fake ctx:
- `ctx.montra` gives `addresses` / `menu` / `quotes`;
- `ctx.read` is a `fakeRpc` with `eth_call` routed by target and function (via `ethCallHandler` for the factory, lens, ERC-20, and the predictions), plus `eth_getCode`, `eth_getBalance`, `eth_estimateGas`, `eth_getTransactionCount` and `eth_getBlockByNumber`;
- `ctx.metadata.uploadDocument` returns `{ uri: 'ipfs://doc' }`;
- `ctx.rpcHealth` returns `{ ok: true, sends: { enabled: true } }`.

The launch `eth_call` fake checks `firstBuyMinOut`. With `MaxUint256` it throws `FirstBuySlippage(received = amount × 1000)`. Otherwise it returns `(predictedToken, poolId)`. Cases, one `test(...)` each with explicit asserts:
```js
// ok path (HYPE, 1%, no window, first buy 1, two wallet buys 0.1 / 0.2):
//   plan.ok === true; plan.predicted.token === local CREATE2 prediction; plan.value === fee + 1e18 (as string);
//   plan.firstBuy.minOut === expectedOut * 99 / 100; plan.buys[k].expectedOut === out(a+S_k) - out(a+S_{k-1});
//   plan.salt is 32 bytes and plan.params.salt === plan.salt; no eth_sendRawTransaction anywhere in ctx.read.calls.
// validation: empty name -> ok false with the shared validator's message; fee route to 0x…dEaD -> refused.
// fee recipient that has code (eth_getCode != 0x) -> refused; HOLDERS sentinel is not code-checked.
// no enabled row for (quote, tier, window) -> error naming the three.
// launchEnabled false -> error; RPC health sends.enabled false -> error.
// dev wallet with code -> error; dev balance below value + gas -> error.
// first buy above FIRST_BUY_MAX_SUPPLY_PCT of supply -> error naming the cap.
// predicted token already has code -> error.
// local and on-chain token predictions differ -> error (never launch on a disagreement).
// simulation returns a different token -> error.
// ERC-20 row with allowance short: needsFactoryApproval true, simulation skipped with a warning, value === fee only.
// window row: plan.window.seconds set, every buy has estimate: true, and a warning that buys wait for the window.
// a buy wallet that is not a bundle wallet -> error; a wallet short of amount + gas -> error naming it.
```

`backend/src/routes/launch.test.js`:
- `POST /api/launch/logo` without the key → 401;
- with an `image/png` body → calls `ctx.metadata.uploadImage` and returns its `uri`;
- an `image/svg+xml` body → 400;
- `POST /api/launch/preflight` returns 422 with errors for a bad input, and on success returns `planId` with a job of status `'planned'` in the store;
- the response never contains `"raw"`.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/jobs/preflight.test.js src/routes/launch.test.js`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement `backend/src/jobs/preflight.js`**

Implement exactly the spec's Preflight steps 1-9 (section 4 of the design), in this structure:
```js
'use strict';
const { getAddress, MaxUint256 } = require('ethers');
const { FACTORY, ERC20, HYPE, HOLDERS } = require('../montra/abi');
const { callView, callMany, latestBlock } = require('../montra/call');
const { findRow, getModuleSet } = require('../montra/rows');
const L = require('../montra/launch');
const { feeFieldsFromBase } = require('../send/fees');
const { GAS } = require('../montra/trade');
const { validateLaunchInput } = require('../../../shared/inputLimits');
const { routeFor, validateFeeRoute, locksFee } = require('../../../shared/feeRoute');
const { parseUnits } = require('../../../shared/units');
const { pctOfSupply, capFirstBuyTokens } = require('../../../shared/supplyShare');

const DEFAULT_SUPPLY = 10n ** 27n; // 1e9 tokens; implementation-facts.md §3
const str = (v) => (typeof v === 'bigint' ? v.toString() : v);

async function preflight(ctx, { keystore, input }) {
  const errors = [];
  const warnings = [];
  const fail = (msg) => { errors.push(msg); };

  // 1. Input (shared validators, the same code the form runs).
  errors.push(...validateLaunchInput(input));
  const route = routeFor(input.feeRoute || { kind: 'dev' });
  errors.push(...validateFeeRoute(route));
  if (!input.logoURI) fail('Upload a logo first.');

  // 2. Live state, all fresh.
  const addrs = await ctx.montra.addresses({ fresh: true });
  const menu = await ctx.montra.menu({ fresh: true });
  const quotes = await ctx.montra.quotes({ fresh: true });
  const quoteAddr = getAddress(input.quote || HYPE);
  const quote = quotes.find((q) => q.address === quoteAddr);
  if (!quote) fail('That quote asset is not enabled on Montra.');
  const row = findRow(menu, { quote: quoteAddr, tierPct: Number(input.tierPct), windowSec: Number(input.windowSec || 0) });
  if (!row) fail(`Montra has no enabled launch row for ${quote ? quote.symbol : quoteAddr}, ${input.tierPct}% and a ${input.windowSec || 0} s window.`);
  const [[enabled], [launchFee]] = await callMany(ctx.read, [
    { to: addrs.factory, iface: FACTORY, fn: 'launchEnabled' },
    { to: addrs.factory, iface: FACTORY, fn: 'launchFee' },
  ]);
  if (!enabled) fail('Montra has launches switched off right now.');
  const health = await ctx.rpcHealth();
  if (!health.ok || !health.sends || health.sends.enabled === false) fail(`The Montra RPC is not accepting sends (${health.reason || 'unknown'}).`);
  if (errors.length) return { ok: false, errors, warnings };

  // 3. The dev wallet: plain EOA, nonce, balance.
  // 4. Server-only fee-route checks: every non-HOLDERS recipient must have no code and not be a Montra system address.
  // 5. Metadata document (content-hashed, so a repeated preflight returns the same URI).
  // 6. Salt, module set, both token predictions (must agree), pool key / id, splitter (when the route deploys one), no code at the token.
  // 7. First buy: parse, cap against FIRST_BUY_MAX_SUPPLY_PCT, quote via L.quoteFirstBuy, minOut = out*99/100.
  //    ERC-20 row: dev quote balance >= firstBuy, allowance(dev, factory) — if short: needsFactoryApproval = true and skip 8 with a warning.
  // 8. Simulate the launch (must return the predicted token and poolId) and estimate gas.
  // 9. Wallet buys: each a bundle wallet; HYPE row: balance >= amount + GAS.swapCap*maxFee (+ GAS.approve*maxFee if approveAfterBuy);
  //    ERC-20 row: quote balance >= amount and allowance(wallet, router) >= amount (else error pointing to the Transfer page approval);
  //    expected tokens: out_k = quoteFirstBuy(a + S_k) - quoteFirstBuy(a + S_{k-1}) (out(0) = 0); estimate = Boolean(row.window).
  // 10. Totals: teamPct over firstBuy + buys; cost; etaSeconds = 10 + (row.window ? row.window.seconds : 0) + buys.length * 3.4 * (approveAfterBuy ? 2 : 1).
  return { ok: errors.length === 0, errors, warnings /* , …every Plan field, bigints via str() */ };
}

module.exports = { preflight, DEFAULT_SUPPLY };
```

Fill in sections 3-10 using only the functions named in the comments: `callView` / `callMany`, `latestBlock`, `getModuleSet`, `L.newSalt`, `L.predictTokenLocal`, `L.predictTokenOnChain`, `L.poolKeyFor`, `L.poolIdOf`, `L.predictSplitterOnChain`, `L.buildLaunchParams`, `L.launchValue`, `L.quoteFirstBuy`, `L.simulateLaunch`, `L.estimateLaunchGas`, `feeFieldsFromBase`, `parseUnits`, `capFirstBuyTokens`, `pctOfSupply`.
- `maxFeePerGas` comes from `feeFieldsFromBase(latestBlock().baseFeePerGas)`.
- The metadata document's `links` are built from `input.socials` in the shape facts §6 gives.
- **Every refusal is pushed to `errors` as one plain sentence.** Never throw for an operator-fixable problem.
- **A `LaunchSimulationError`** becomes `errors.push(err.message)`.
- The plan serializes every bigint as a decimal string (`str`), because it is stored as JSON.

- [ ] **Step 4: Implement `backend/src/routes/launch.js` (logo and preflight)**

```js
'use strict';
const express = require('express');
const { requireApiKey } = require('../middleware/auth');
const { keystoreFor } = require('../wallets/keystore');
const { IMAGE_TYPES, LIMITS } = require('../../../shared/inputLimits');
const { preflight } = require('../jobs/preflight');
const { publicJob } = require('./jobView');

module.exports = function launchRoutes(ctx) {
  const r = express.Router();

  r.post('/launch/logo', requireApiKey, express.raw({ type: () => true, limit: LIMITS.imageBytes + 1024 }), async (req, res, next) => {
    try {
      const type = (req.get('content-type') || '').split(';')[0].trim();
      if (!IMAGE_TYPES.includes(type)) return res.status(400).json({ error: 'The logo must be PNG, JPEG, WebP or GIF.' });
      if (!req.body || !req.body.length) return res.status(400).json({ error: 'Empty upload.' });
      if (req.body.length > LIMITS.imageBytes) return res.status(400).json({ error: 'The logo must be 2 MB or smaller.' });
      const out = await ctx.metadata.uploadImage(req.body, type);
      res.json({ uri: out.uri, url: out.url });
    } catch (err) { next(err); }
  });

  r.post('/launch/preflight', requireApiKey, async (req, res, next) => {
    try {
      const keystore = keystoreFor(req.user.id);
      const plan = await preflight(ctx, { keystore, input: req.body || {} });
      if (!plan.ok) return res.status(422).json({ plan });
      const job = ctx.jobs.create(req.user.id, 'launch', { input: req.body, plan, dryRun: ctx.config.dryRun });
      ctx.jobs.update(req.user.id, job.id, (j) => { j.status = 'planned'; });
      res.json({ planId: job.id, plan });
    } catch (err) { next(err); }
  });

  return r;
};
```

`express.raw` must not run on `/launch/preflight`. It is mounted per-route above, so `express.json()` from `server.js` handles preflight. Check that `server.js`'s global `express.json()` ignores image content types (it does: it only parses `application/json`). Mount the routes: `api.use(require('./src/routes/launch')(ctx));`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Read-only live preflight smoke**

With `DRY_RUN=true`, a dev wallet generated in a throwaway `KEYSTORE_PATH`, and a logo URI from a previous upload (or skip the logo check by passing any `ipfs://` string), POST a preflight for HYPE / 1% / no window / no first buy / no buys.

Expected: it fails with a "dev balance" error, since the fresh wallet is empty. That proves the live reads, the predictions and the simulation path ran. Don't fund anything. This step only reads, plus Montra's keyless metadata POST, which is rate-limited and harmless. Skip that POST if you don't want to create a metadata record: pass `logoURI` and stub the document upload by setting `MONTRA_API_URL` to a local fake.

- [ ] **Step 7: Commit**

```bash
git add backend/src/jobs/preflight.js backend/src/jobs/preflight.test.js backend/src/routes/launch.js backend/src/routes/launch.test.js backend/server.js
git commit -m "feat(launch): preflight plan (live reads, predictions, first-buy quote, simulation, buy plan) and logo upload"
```

---

### Task 18: The launch job: launch, confirm, window, wallet buys, approvals

**Files:**
- Create: `backend/src/jobs/launch.js`, `backend/src/jobs/launch.test.js`
- Modify: `backend/src/routes/launch.js` (`POST /launch`, `GET /launch/:id`, `POST /launch/:id/resume`, `GET /launches`), `backend/src/routes/launch.test.js`
- Check (do not re-implement): `backend/src/send/sender.js` already gives every `SendError` a `maybeSent` boolean (added in Task 15 fix round 2). **Step 0:** confirm it with a quick test if none covers it: every `SendError` thrown after an attempt *may have been sent* (the sender's internal `maybeSent` is true, which includes every `resend()`) carries `maybeSent: true`. Every other `SendError` carries `maybeSent: false`. Add one test for each case. The job retry guards below depend on this flag: a buy or sell is re-quoted and re-signed **only** when `err.maybeSent === false` **and** the step's recorded hash has no receipt.

**Interfaces:**
- Consumes:
  - the Plan (Task 17);
  - `runStep`, `clearStep` (Task 15);
  - `encodeLaunch`, `decodeLaunchReceipt`, `simulateLaunch` (Task 9);
  - `tokenView`, `planBurst`, `quoteExactIn`, `buildBuy`, `buildApprove`, `GAS` (Task 10);
  - `waitForWindowEnd` (Task 10);
  - `isKnownHook` (Task 8);
  - `SendError` (Task 7);
  - `historyFor` (Task 3).
- Produces:
  - **`runLaunch(ctx, handle, { keystore, history })`**, writing `job.data.result = { launch: { token, poolId, key, block, firstBuyOut } | null, buys: [{ walletId, status, tokens, pctOfSupply, error }], teamPct, dryRun }` and `job.data.windowRemaining`.
  - **Routes:**
    - `POST /api/launch` with `{ planId, confirm: true }` → `{ job }`. The plan must be a `'planned'` launch job no older than 30 minutes; otherwise 409 "run Preflight again";
    - `GET /api/launch/:id`;
    - `POST /api/launch/:id/resume`;
    - `GET /api/launches` → the history list.

- [ ] **Step 1: Write the failing tests**

`backend/src/jobs/launch.test.js`, with a fake ctx as in Task 17. `ctx.sender` records sends and returns `{ receipt }` for the launch with `TokenLaunched` / `Initialize` logs built by `FACTORY.encodeEventLog` / `POOL_MANAGER.encodeEventLog` for the predicted token and pool. Cases:
```js
// 1. happy path, no window: re-checks live state; sends exactly one 'launch' step from the dev wallet with
//    to = factory, data = encodeLaunch(plan.params), value = plan.value, kind 'launch', priority 0;
//    then one buy per wallet (priority 0, kind 'trade', value = amountIn on HYPE, minOut from planBurst at one block),
//    then one approval per wallet AFTER its buy (kind 'approval'); result.buys all 'mined'.
// 2. a live value changed since preflight (launchFee or the row's totalFeePips or the factory address) -> job fails
//    with "run Preflight again" and NOTHING was sent.
// 3. the receipt's token != predicted -> job fails loudly ("launched token differs from the prediction") and no buy is sent.
// 4. window row: waitForWindowEnd is awaited before the first buy (fake the block timestamps), windowRemaining updated.
// 5. a buy refused with TooLittleReceived is re-quoted once at latest and re-sent; a second refusal marks that wallet 'failed'
//    and the other wallets still buy. A refusal with err.maybeSent === true is NEVER re-quoted (the wallet fails), and
//    neither is one whose recorded step hash already has a receipt ("already landed; not buying twice").
// 6. resume after a crash with the 'launch' step 'sent' (raw present): resend is used, NOT a new launch;
//    the reconcile callback reports 'landed' when eth_getCode(predicted token) != '0x'.
// 7. dry run (ctx.config.dryRun = true, sender returns { dryRun: true }): one launch signed, no buys attempted,
//    result.dryRun === true and the log says the buys run only after a real launch lands.
// 8. ERC-20 row with needsFactoryApproval: an 'approveFactory' step (dev, approve(factory, firstBuy)) precedes the launch,
//    then the launch is re-simulated before sending.
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && node --test src/jobs/launch.test.js`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement `backend/src/jobs/launch.js`**

```js
'use strict';
const { getAddress, toQuantity } = require('ethers');
const { FACTORY, ERC20, HYPE } = require('../montra/abi');
const { callMany, callView, latestBlock } = require('../montra/call');
const { isKnownHook } = require('../montra/registry');
const L = require('../montra/launch');
const T = require('../montra/trade');
const { waitForWindowEnd } = require('../montra/antisnipe');
const { runStep, clearStep } = require('./steps');
const { pctOfSupply } = require('../../../shared/supplyShare');

const BUY_DEADLINE_S = 300; // quotes are protected by minOut; the deadline only bounds a stuck send

function toBig(params) { /* revive the plan's stringified bigints into the LaunchParams shape (supply, firstBuyAmount, firstBuyMinOut, permit.deadline, configId) */ }

async function assertUnchanged(ctx, plan) {
  const addrs = await ctx.montra.addresses({ fresh: true });
  const menu = await ctx.montra.menu({ fresh: true });
  const [[enabled], [fee]] = await callMany(ctx.read, [
    { to: addrs.factory, iface: FACTORY, fn: 'launchEnabled' },
    { to: addrs.factory, iface: FACTORY, fn: 'launchFee' },
  ]);
  const row = menu.find((r) => r.id === plan.row.id);
  const changed = [];
  if (addrs.factory !== plan.addresses.factory) changed.push('the factory address');
  if (addrs.router !== plan.addresses.router) changed.push('the router address');
  if (addrs.lens !== plan.addresses.lens) changed.push('the lens address');
  if (!enabled) changed.push('launches are switched off');
  if (fee.toString() !== plan.launchFee) changed.push('the launch fee');
  if (!row || !row.enabled || row.totalFeePips !== plan.row.totalFeePips || JSON.stringify(row.window) !== JSON.stringify(plan.row.window) || row.quote !== plan.row.quote) changed.push('the launch row');
  if (changed.length) throw new Error(`Montra changed ${changed.join(', ')} since Preflight; run Preflight again.`);
  return addrs;
}

async function runLaunch(ctx, handle, { keystore, history }) {
  const job = handle.get();
  const { plan } = job.data;
  const dev = keystore.signer(keystore.devWallet().id);
  const params = toBig(plan.params);
  const predicted = plan.predicted;
  let launch = job.data.result && job.data.result.launch;

  if (!launch) {
    const already = job.steps.launch && (job.steps.launch.status === 'sent' || job.steps.launch.status === 'mined');
    const addrs = already ? plan.addresses : await assertUnchanged(ctx, plan);

    if (plan.needsFactoryApproval) {
      await runStep(ctx, handle, 'approveFactory', { wallet: dev, kind: 'approval', priority: 0, tx: { ...T.buildApprove({ token: plan.quote.address, spender: addrs.factory, amount: BigInt(plan.firstBuy.amountIn) }), gasLimit: T.GAS.approve } });
      if (!ctx.config.dryRun) {
        const sim = await L.simulateLaunch(ctx.read, { factory: addrs.factory, from: dev.address, params, value: BigInt(plan.value) });
        if (sim.token !== getAddress(predicted.token) || sim.poolId !== predicted.poolId) throw new Error('The launch simulation no longer returns the predicted token; run Preflight again.');
      }
    }

    const sent = await runStep(ctx, handle, 'launch', {
      wallet: dev, kind: 'launch', priority: 0,
      tx: { to: addrs.factory, data: L.encodeLaunch(params), value: BigInt(plan.value), gasLimit: BigInt(plan.gasLimit) },
      reconcile: async () => ((await ctx.read.call('eth_getCode', [predicted.token, 'latest'])) !== '0x' ? 'landed' : 'absent'),
    });

    if (sent.dryRun) {
      handle.update((j) => { j.data.result = { launch: null, buys: [], teamPct: null, dryRun: true }; j.log.push({ at: ctx.now(), message: `DRY RUN: the launch was signed, not sent. ${plan.buys.length} wallet buys run only after a real launch lands.` }); });
      return;
    }

    const receipt = sent.receipt || (await ctx.read.call('eth_getTransactionReceipt', [handle.get().steps.launch.hash]));
    const decoded = L.decodeLaunchReceipt(receipt, { factory: plan.addresses.factory, poolManager: plan.addresses.poolManager });
    if (decoded.token !== getAddress(predicted.token) || decoded.poolId !== predicted.poolId) throw new Error(`The launched token ${decoded.token} differs from the prediction ${predicted.token}. Stopping before any buy.`);
    if (decoded.key && !(await isKnownHook(ctx.read, ctx.config.montraRegistry, decoded.key.hooks))) throw new Error('The new pool\'s hook is not a known Montra hook. Stopping before any buy.');
    launch = { token: decoded.token, poolId: decoded.poolId, key: decoded.key, block: Number(BigInt(receipt.blockNumber)), firstBuyOut: decoded.firstBuyOut.toString() };
    handle.update((j) => { j.data.result = { launch, buys: [], teamPct: null, dryRun: false }; });
    if (history) history.record({ type: 'launch', at: ctx.now(), token: launch.token, poolId: launch.poolId, name: plan.params.name, symbol: plan.params.symbol, hash: handle.get().steps.launch.hash });
  }

  if (plan.window) {
    await waitForWindowEnd({ rpc: ctx.read, lens: plan.addresses.lens, hook: plan.addresses.hook, poolId: launch.poolId, sleep: ctx.sleep, onTick: (s) => handle.update((j) => { j.data.windowRemaining = s; }) });
    handle.update((j) => { j.data.windowRemaining = 0; });
  }

  await runBuys(ctx, handle, { keystore, plan, launch });
}

async function runBuys(ctx, handle, { keystore, plan, launch }) {
  const view = await T.tokenView(ctx.read, plan.addresses.lens, launch.token);
  const block = await latestBlock(ctx.read);
  const pending = plan.buys.filter((b) => !(handle.get().steps[`buy:${b.walletId}`] || {}).status || handle.get().steps[`buy:${b.walletId}`].status !== 'mined');
  const quotes = await T.planBurst(ctx.read, plan.addresses.router, { key: view.key, zeroForOne: T.buyDirection(view.quoteIsCurrency0), amounts: pending.map((b) => BigInt(b.amountIn)), slippageBps: plan.slippageBps, blockTag: toQuantity(block.number) });
  const deadline = block.timestamp + BUY_DEADLINE_S;

  const outcomes = await Promise.allSettled(pending.map((b, k) => buyOne(ctx, handle, { keystore, plan, view, b, minOut: quotes[k].minOut, deadline })));
  // Summarize: read balances once and write result.buys and teamPct (dev + every buying wallet) against plan.supply.
  const wallets = [keystore.devWallet(), ...plan.buys.map((b) => ({ id: b.walletId, address: b.address }))];
  const bals = await callMany(ctx.read, wallets.map((w) => ({ to: launch.token, iface: ERC20, fn: 'balanceOf', args: [w.address] })));
  const supply = BigInt(plan.supply);
  handle.update((j) => {
    j.data.result.buys = plan.buys.map((b) => {
      const i = wallets.findIndex((w) => w.id === b.walletId);
      const s = j.steps[`buy:${b.walletId}`] || {};
      const failed = outcomes[pending.findIndex((p) => p.walletId === b.walletId)];
      return { walletId: b.walletId, status: s.status || 'skipped', tokens: bals[i][0].toString(), pctOfSupply: pctOfSupply(bals[i][0], supply), error: failed && failed.status === 'rejected' ? failed.reason.message : null };
    });
    j.data.result.teamPct = pctOfSupply(bals.reduce((a, r) => a + r[0], 0n), supply);
  });
  const failures = outcomes.filter((o) => o.status === 'rejected');
  if (failures.length) throw new Error(`${failures.length} of ${pending.length} wallet buys failed; see each wallet's error. Resume retries only those.`);
}

async function buyOne(ctx, handle, { keystore, plan, view, b, minOut, deadline }) {
  if (handle.shouldStop()) return;
  const wallet = keystore.signer(b.walletId);
  const key = `buy:${b.walletId}`;
  const build = (min) => ({ ...T.buildBuy({ router: plan.addresses.router, key: view.key, quoteIsCurrency0: view.quoteIsCurrency0, quote: plan.quote.address, amountIn: BigInt(b.amountIn), minOut: min, recipient: wallet.address, deadline }), gasLimit: T.GAS.swapCap });
  try {
    await runStep(ctx, handle, key, { wallet, kind: 'trade', priority: 0, tx: build(minOut) });
  } catch (err) {
    if (!err.revert || !['TooLittleReceived', 'Expired'].includes(err.revert.name) || err.maybeSent) throw err;
    const prior = handle.get().steps[key];
    if (prior && prior.hash && (await ctx.read.call('eth_getTransactionReceipt', [prior.hash]))) throw new Error(`The earlier buy for wallet ${b.walletId} already landed; not buying twice.`);
    clearStep(handle, key);
    const fresh = await T.quoteExactIn(ctx.read, plan.addresses.router, { key: view.key, zeroForOne: T.buyDirection(view.quoteIsCurrency0), amountIn: BigInt(b.amountIn) });
    const block = await latestBlock(ctx.read);
    await runStep(ctx, handle, key, { wallet, kind: 'trade', priority: 0, tx: { ...build((fresh * BigInt(10000 - plan.slippageBps)) / 10000n), data: T.buildBuy({ router: plan.addresses.router, key: view.key, quoteIsCurrency0: view.quoteIsCurrency0, quote: plan.quote.address, amountIn: BigInt(b.amountIn), minOut: (fresh * BigInt(10000 - plan.slippageBps)) / 10000n, recipient: wallet.address, deadline: block.timestamp + BUY_DEADLINE_S }).data } });
  }
  if (plan.approveAfterBuy) {
    await runStep(ctx, handle, `approve:${b.walletId}`, { wallet, kind: 'approval', tx: { ...T.buildApprove({ token: handle.get().data.result.launch.token, spender: plan.addresses.router }), gasLimit: T.GAS.approve } });
  }
}

module.exports = { runLaunch, assertUnchanged };
```

Write `toBig` so that it revives every bigint-typed field of `LaunchParams` from the plan's strings: `supply`, `firstBuyAmount`, `firstBuyMinOut`, `permit.deadline`, and `configId` if its ABI type is uint. Tidy the retry branch in `buyOne` so the re-quoted minimum and the fresh deadline are computed once, then passed to `build`; avoid the duplicated `buildBuy` call shown. Test case 5 must still pass.

- [ ] **Step 4: Add the routes**

In `routes/launch.js`:
- **`POST /launch`:**
  - `requireApiKey`;
  - `confirm === true` is required (400 otherwise);
  - the job must exist, be of type `launch` with status `planned`, and be younger than 30 minutes (409 otherwise);
  - `assertSameMode(ctx, job)`, from `routes/jobView.js`: a plan made in dry run never launches live (409);
  - accounts = dev + every buy wallet;
  - before starting, `await assertNoPendingSends(ctx, req.user.id, accounts)` (from `jobs/pending.js`, Task 15): 409 while an earlier job has a send from the dev or a buy wallet that may still land; add a route test;
  - `ctx.runner.start({ …, run: (h) => runLaunch(ctx, h, { keystore, history: historyFor(req.user.id) }) })`.
- **`GET /launch/:id`** → `publicJob`.
- **`POST /launch/:id/resume`:** only for `stopped | failed | needs-reconcile` launch jobs, and only after `assertSameMode(ctx, job)`.
- **Sender `'unconfirmed'`:** when the sender throws `SendError` with `action: 'unconfirmed'` (the transaction may still land), the job fails with a message saying so, and Resume reconciles through `resend()`.
- **`GET /launches`** → `historyFor(req.user.id).list()`.

Add route tests:
- no `confirm` → 400;
- a stale plan → 409;
- a planned job starts → 200 with status `running`;
- resume of a `done` job → 409.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/jobs/launch.js backend/src/jobs/launch.test.js backend/src/routes/launch.js backend/src/routes/launch.test.js
git commit -m "feat(launch): launch job with change check, reconcile-by-code, window wait, paced wallet buys and approvals"
```

---

### Task 19: The sell job

**Files:**
- Create: `backend/src/jobs/sell.js`, `backend/src/jobs/sell.test.js`, `backend/src/routes/sell.js`, `backend/src/routes/sell.test.js`
- Modify: `backend/server.js` (mount `routes/sell`)

**Interfaces:**
- Consumes: Task 10's builders and quotes; `runStep` / `clearStep`; the `SendError` revert names.
- Produces:
  - **`runSell(ctx, handle, { keystore })`**, where `job.data = { token, walletIds, pct, recipient: 'dev'|'self', slippageBps }`.
    - Per wallet: `approveSell:<walletId>` (only when the allowance is below the amount), then `sell:<walletId>`.
    - The result goes to `job.data.result = [{ walletId, status, amountIn, received, error }]`.
  - **Routes:**
    - `POST /api/sell` with `{ token, walletIds, pct, recipient = 'dev', slippageBps = config.defaultSlippageBps }` → `{ job }`. `walletIds` may include the dev wallet's id, and `pct` is an integer 1-100;
    - `GET /api/sell/:id`;
    - `POST /api/sell/:id/stop | resume`.

- [ ] **Step 1: Write the failing tests**

`backend/src/jobs/sell.test.js`, with fakes as before:
```js
// 1. pct 100 sells exactly balanceOf (read at latest), zeroForOne = !quoteIsCurrency0, value 0, gasLimit 300000n, recipient = dev address.
// 2. pct 25 sells floor(balance * 25 / 100).
// 3. recipient 'self' pays the wallet itself.
// 4. allowance >= amount -> no approval step; allowance short -> approve(router, MaxUint256) first, kind 'approval'.
// 5. zero balance -> wallet 'skipped', nothing sent.
// 6. deadline = latest block timestamp + 20; minOut = quote * (10000 - slippageBps) / 10000.
// 7. TooLittleReceived once -> re-quoted and re-sent; twice -> that wallet 'failed', others continue.
// 8. no retry when err.maybeSent is true, when the step hash has a receipt, or when the balance no longer covers amountIn.
```

- [ ] **Step 2: Implement `backend/src/jobs/sell.js`**

```js
'use strict';
const { MaxUint256 } = require('ethers');
const { ERC20 } = require('../montra/abi');
const { callView, latestBlock } = require('../montra/call');
const T = require('../montra/trade');
const { runStep, clearStep } = require('./steps');

const SELL_DEADLINE_S = 20;

async function runSell(ctx, handle, { keystore }) {
  const { token, walletIds, pct, recipient, slippageBps } = handle.get().data;
  const { lens, router } = await ctx.montra.addresses();
  const view = await T.tokenView(ctx.read, lens, token);
  const devAddr = keystore.devWallet().address;
  const results = await Promise.allSettled(walletIds.map((id) => sellOne(ctx, handle, { keystore, id, token, pct, to: recipient === 'self' ? null : devAddr, slippageBps, lens, router, view })));
  handle.update((j) => {
    j.data.result = walletIds.map((id, i) => {
      const s = j.steps[`sell:${id}`] || {};
      return { walletId: id, status: s.status || 'skipped', amountIn: s.amountIn || '0', error: results[i].status === 'rejected' ? results[i].reason.message : null };
    });
  });
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) throw new Error(`${failed} of ${walletIds.length} sells failed; Resume retries only those.`);
}

async function sellOne(ctx, handle, { keystore, id, token, pct, to, slippageBps, lens, router, view }) {
  if (handle.shouldStop()) return;
  const wallet = keystore.signer(id);
  const balanceNow = async () => (await callView(ctx.read, { to: token, iface: ERC20, fn: 'balanceOf', args: [wallet.address] }))[0];
  const bal = await balanceNow();
  const amountIn = pct === 100 ? bal : (bal * BigInt(pct)) / 100n;
  if (amountIn === 0n) return;
  const [allowance] = await callView(ctx.read, { to: token, iface: ERC20, fn: 'allowance', args: [wallet.address, router] });
  if (allowance < amountIn) {
    await runStep(ctx, handle, `approveSell:${id}`, { wallet, kind: 'approval', tx: { ...T.buildApprove({ token, spender: router, amount: MaxUint256 }), gasLimit: T.GAS.approve } });
  }
  const key = `sell:${id}`;
  handle.update((j) => { j.steps[key] = { ...(j.steps[key] || {}), amountIn: amountIn.toString() }; });
  const attempt = async () => {
    const q = await T.quoteExactIn(ctx.read, router, { key: view.key, zeroForOne: T.sellDirection(view.quoteIsCurrency0), amountIn });
    const { timestamp } = await latestBlock(ctx.read);
    const tx = T.buildSell({ router, key: view.key, quoteIsCurrency0: view.quoteIsCurrency0, amountIn, minOut: (q * BigInt(10000 - slippageBps)) / 10000n, recipient: to || wallet.address, deadline: timestamp + SELL_DEADLINE_S });
    return runStep(ctx, handle, key, { wallet, kind: 'trade', tx: { ...tx, gasLimit: T.GAS.swapCap } });
  };
  try {
    await attempt();
  } catch (err) {
    if (!err.revert || !['TooLittleReceived', 'Expired'].includes(err.revert.name) || err.maybeSent) throw err;
    const prior = handle.get().steps[key];
    if (prior && prior.hash && (await ctx.read.call('eth_getTransactionReceipt', [prior.hash]))) throw new Error(`The earlier sell for wallet ${id} already landed; not selling twice.`);
    // The balance must still cover the amount; a sell that landed unseen would have spent it.
    if ((await balanceNow()) < amountIn) throw new Error(`Wallet ${id} no longer holds the amount to sell; not retrying.`);
    clearStep(handle, key);
    handle.update((j) => { j.steps[key] = { amountIn: amountIn.toString() }; });
    await attempt();
  }
}

module.exports = { runSell };
```

`clearStep` followed by re-seeding `amountIn` leaves the step with no `status`, so `runStep` sends fresh. Keep that order. Write `routes/sell.js` on the fund routes' pattern:
- validate `token` (an address with code, and `tokenView` succeeds), `walletIds` (the user's dev or bundle wallets), `pct` (an integer 1-100), `recipient` and `slippageBps`;
- before creating the job, `await assertNoPendingSends(ctx, req.user.id, accounts)` (from `jobs/pending.js`, Task 15): 409 while an earlier job has a send from these wallets that may still land; add a route test;
- accounts = the selling wallets;
- resume calls `assertSameMode(ctx, job)` first;
- add route tests: 401, 400 for a bad pct or an unknown wallet, 200 starting a job, and 409 resuming a dry-run job on a live server.

- [ ] **Step 3: Run the tests to verify they pass**

Run: `cd backend && npm test`. Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add backend/src/jobs/sell.js backend/src/jobs/sell.test.js backend/src/routes/sell.js backend/src/routes/sell.test.js backend/server.js
git commit -m "feat(sell): resumable sell job (exact balance or %, approvals, re-quote once) and its routes"
```

---

### Task 20: Frontend shell: copied styles and shell components, sidebar with two pages, health banner, API client

**Files:**
- Create (copied, rebranded, per the copy manifest): `frontend/index.html`, `frontend/vite.config.js` (including the plugin that lets the browser load `../shared/*.js`), `frontend/src/main.jsx`, `frontend/src/styles.css`, `frontend/src/shell.css`, `frontend/src/ThemeToggle.jsx`, `frontend/src/format.js`, and `frontend/src/components/{Section,Step,Sequence,Modal,Toaster,Address,BackupControls}.jsx` with `backupScope.js` and `xlsx.js`
- Create: `frontend/src/App.jsx` (new), `frontend/src/api.js` (new, modelled on the copied one), `frontend/src/lib/jobs.js`, `frontend/src/lib/jobs.test.js`
- Create: `frontend/src/pages/TransferPage.jsx`, `frontend/src/pages/LaunchPage.jsx` (placeholders rendering a `Section` title; Tasks 21-22 fill them)
- Delete: `frontend/src/placeholder.test.js`

**Interfaces:**
- Consumes: the backend routes from Tasks 14-19.
- Produces:
  - **`api`** (`frontend/src/api.js`): every call returns parsed JSON or throws `Error(message)` built from `{ error }` / `{ plan.errors }`. It sends the `x-api-key` header, with the key from `localStorage` as in the copied `api.js`. Calls:
    - **status:** `health()`, `menu()`;
    - **wallets:** `wallets({ quote, token })`, `generate(count, label, role)`, `importKeys(keys, label, role)`, `removeWallet(id)`, `exportKey(id)`, `backup(opts)`;
    - **funding:** `fund(body)`, `fundJob(id)`, `stopFund(id)`, `resumeFund(id)`, `budget()`;
    - **sweep:** `sweep(body)`, `sweepJob(id)`, `stopSweep(id)`, `resumeSweep(id)`;
    - **launch:** `uploadLogo(file)`, `preflight(body)`, `launch(planId)`, `launchJob(id)`, `resumeLaunch(id)`, `launches()`;
    - **sell:** `sell(body)`, `sellJob(id)`, `stopSell(id)`, `resumeSell(id)`.
  - **`summarizeJob(job)`** (`lib/jobs.js`) → `{ total, mined, signed, sent, failed, skipped, status, dryRun }`, with steps counted by status.
  - **`usePollJob(fetcher, id, { intervalMs = 1500 })`** → `job | null`. It stops polling when `job.status` is `done | failed | stopped`.

- [ ] **Step 1: Write the failing helper test**

`frontend/src/lib/jobs.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeJob, isFinal } from './jobs.js';

test('counts steps by status', () => {
  const s = summarizeJob({ status: 'running', data: { dryRun: false }, steps: { a: { status: 'mined' }, b: { status: 'sent' }, c: { status: 'mined' }, d: {} } });
  assert.deepEqual(s, { total: 4, mined: 2, signed: 0, sent: 1, failed: 0, skipped: 1, status: 'running', dryRun: false });
});

test('final states', () => {
  for (const st of ['done', 'failed', 'stopped']) assert.equal(isFinal(st), true);
  for (const st of ['running', 'planned', 'needs-reconcile']) assert.equal(isFinal(st), false);
});
```

Run: `cd frontend && npm test`. Expected: FAIL (module missing).

- [ ] **Step 2: Implement `lib/jobs.js`**

```js
export const isFinal = (status) => status === 'done' || status === 'failed' || status === 'stopped';

export function summarizeJob(job) {
  const out = { total: 0, mined: 0, signed: 0, sent: 0, failed: 0, skipped: 0, status: job.status, dryRun: Boolean(job.data && job.data.dryRun) };
  for (const s of Object.values(job.steps || {})) {
    out.total += 1;
    if (s.status === 'mined') out.mined += 1;
    else if (s.status === 'signed') out.signed += 1;
    else if (s.status === 'sent') out.sent += 1;
    else if (s.status === 'reverted') out.failed += 1;
    else out.skipped += 1;
  }
  return out;
}
```

Put `usePollJob` in `frontend/src/lib/usePollJob.js`: a React hook with `useEffect` and `setTimeout`, which stops on `isFinal`. Run `cd frontend && npm test`. Expected: PASS.

- [ ] **Step 3: Copy the shell files per the copy manifest, and write `App.jsx` and `api.js`**

**`App.jsx`:** the copied shell layout (sidebar + main), with exactly two sidebar entries, **Transfer** and **Launch**, held in `useState('transfer')` and persisted to `localStorage`. Its health banner polls `api.health()` every 15 s and shows:
- a **DRY RUN** badge when `dryRun` is true ("nothing is broadcast");
- the chain (Elysium 99901);
- the RPC route, plus a warning strip when `rpc.ok === false` or `rpc.reason` is set ("Montra RPC is not accepting sends: <reason>"; this is Montra's side, not the console's);
- the API-key prompt, as in the copied console.

The selected quote asset is app state (`useState(HYPE)`), passed to both pages. The menu is loaded once with `api.menu()` and passed down.

**Rebrand:** the title is "montra-launcher", and every "ETH" meaning the gas token is written "HYPE". The rebrand test must pass.

- [ ] **Step 4: Build and check**

Run: `cd frontend && npm run build`. Expected: success.
Run: `npm test` at the root. Expected: PASS, including the rebrand test across the new frontend files.
Run: `npm run dev`, open `http://localhost:5173`. Expected: the sidebar with Transfer and Launch, and the DRY RUN badge. The health banner shows the live registry's factory address.

- [ ] **Step 5: Commit**

```bash
git add frontend
git commit -m "feat(ui): console shell with Transfer and Launch pages, health banner and API client"
```

---

### Task 21: Transfer page

**Files:**
- Create: `frontend/src/components/DevWalletPanel.jsx`, `WalletsPanel.jsx` (copied and trimmed per the manifest)
- Create: `frontend/src/components/FundPanel.jsx`, `SweepPanel.jsx` (new)
- Create: `frontend/src/lib/fundPlan.js`, `frontend/src/lib/fundPlan.test.js`
- Modify: `frontend/src/pages/TransferPage.jsx`

**Interfaces:**
- Consumes: `api.*`, `summarizeJob`, `usePollJob` (Task 20); the quote list from `api.menu()`; `shared/units` (`parseUnits`, `formatUnits`).
- Produces:
  - **`splitEvenly(totalText, count, decimals)`** → `string[]`, amounts adding up exactly to the total, with the remainder on the last wallet.
  - **`fundRows(wallets, entries)`** → the body's `targets`, dropping rows where both amounts are empty or zero.
  - **`fundTotals(targets, decimals)`** → `{ hype: bigint, quote: bigint }`.

The page has four panels, top to bottom.

**1. Dev wallet** (copied `DevWalletPanel`):
- generate or import the single dev wallet;
- show its address, and its HYPE and quote balances;
- export its key behind a confirm;
- show the deposit rule as a callout: "Fund this address on Elysium by depositing from a plain HyperEVM wallet (arrives in 6-44 s). Never deposit from a contract or a 7702-delegated wallet: the funds land at an address no key controls."

**2. Wallets** (copied `WalletsPanel`, trimmed):
- generate N (up to `MAX_WALLETS`), import keys, label, delete (with the archive note), and back up with `BackupControls`;
- a table of address, label, HYPE, quote and token balances;
- the token column appears once a token address is set on the page (an input "Token (optional)", prefilled from the latest launch in `api.launches()`).

**3. Fund:**
- a table with one row per bundle wallet: an HYPE input, and a quote input when the selected quote is not HYPE;
- "Split evenly" buttons for each column (`splitEvenly`);
- a mode toggle, Exact / Top up to, with the help text "Top up sends only the difference from what the wallet holds";
- an "Approve quote for buys" checkbox, default on and shown only for ERC-20 quotes;
- totals against the dev wallet's balances, with a red shortfall line when short;
- the budget line from `api.budget()`: "Dev wallet: N of 600 non-trade sends used in 24 h";
- **Start**, **Stop** and **Resume**;
- while a job runs, `usePollJob(api.fundJob, id)` drives a per-wallet status table (HYPE / quote / approval: pending · signed · sent · mined · skipped), plus the dry-run banner when `job.data.dryRun`.

**4. Sweep:**
- select wallets (checkboxes with an all/none toggle);
- include the token (from the token input) and the quote (when ERC-20);
- **Start**, **Stop** and **Resume**;
- per-wallet statuses;
- help text: "Tokens first, then HYPE down to about zero, back to the dev wallet."

- [ ] **Step 1: Write the failing helper tests**

`frontend/src/lib/fundPlan.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitEvenly, fundRows, fundTotals } from './fundPlan.js';

test('splitEvenly adds up exactly', () => {
  const parts = splitEvenly('1', 3, 18);
  assert.equal(parts.length, 3);
  const sum = parts.reduce((a, p) => a + BigInt(Math.round(Number(p) * 1e6)), 0n);
  assert.equal(sum, 1_000_000n);
  assert.deepEqual(splitEvenly('0.3', 3, 18), ['0.1', '0.1', '0.1']);
});

test('fundRows drops empty rows', () => {
  const rows = fundRows([{ id: 'a' }, { id: 'b' }], { a: { hype: '0.1', quote: '' }, b: { hype: '', quote: '0' } });
  assert.deepEqual(rows, [{ walletId: 'a', hype: '0.1', quote: '' }]);
});

test('fundTotals in base units', () => {
  assert.deepEqual(fundTotals([{ hype: '0.1', quote: '2' }, { hype: '0.2', quote: '' }], 6), { hype: 3n * 10n ** 17n, quote: 2_000_000n });
});
```

`splitEvenly` must do its arithmetic with `parseUnits` / `formatUnits` in base units, not floats. The first assertion only checks the sum.

- [ ] **Step 2: Implement `lib/fundPlan.js`, importing `../../../shared/units.js` (the Vite plugin converts it)**

```js
import units from '../../../shared/units.js';
const { parseUnits, formatUnits } = units;

export function splitEvenly(totalText, count, decimals) {
  if (!count) return [];
  const total = parseUnits(totalText || '0', decimals);
  const each = total / BigInt(count);
  const parts = Array.from({ length: count }, () => each);
  parts[count - 1] += total - each * BigInt(count);
  return parts.map((p) => formatUnits(p, decimals, decimals));
}

export function fundRows(wallets, entries) {
  return wallets.map((w) => ({ walletId: w.id, hype: (entries[w.id] && entries[w.id].hype) || '', quote: (entries[w.id] && entries[w.id].quote) || '' }))
    .filter((r) => (r.hype && Number(r.hype) > 0) || (r.quote && Number(r.quote) > 0));
}

export function fundTotals(targets, decimals) {
  let hype = 0n; let quote = 0n;
  for (const t of targets) { hype += parseUnits(t.hype || '0', 18); quote += parseUnits(t.quote || '0', decimals); }
  return { hype, quote };
}
```

If the copied Vite plugin exposes `shared/` modules as named exports rather than a default, import `{ parseUnits, formatUnits }` directly. Run the tests in Node too: `node --test` loads ESM, and `shared/units.js` is CommonJS, so Node's CJS interop gives the default export. If the default import fails under `node --test`, import with `createRequire`, but only in a test shim, never in the page code.

Run: `cd frontend && npm test`. Expected: PASS.

- [ ] **Step 3: Build the four panels and wire `TransferPage.jsx`**

Follow the layout and props above. Every money action shows the copied confirm `Modal` first. Every API error becomes a `Toaster` message with the server's sentence.

- [ ] **Step 4: Check it in the browser (dry run, no funds)**

Run: `npm run dev`. With `DRY_RUN=true` and a throwaway `KEYSTORE_PATH`:
1. Generate a dev wallet and 3 bundle wallets.
2. Enter 0.01 HYPE each, then **Start** a fund.

Expected: a fund job runs and every step ends `signed` with the DRY RUN banner. Nothing is broadcast, because the wallets are unfunded and the sender stops at signing in dry run. Sweep: start it, and expect the steps to be skipped for empty wallets. Build: `cd frontend && npm run build` succeeds.

- [ ] **Step 5: Commit**

```bash
git add frontend
git commit -m "feat(ui): Transfer page (dev wallet, wallets, direct funding, sweep)"
```

---

### Task 22: Launch page

**Files:**
- Create: `frontend/src/components/LaunchForm.jsx`, `LogoField.jsx` (copied and rewired to `api.uploadLogo`), `FeeRouteField.jsx`, `PreflightPlan.jsx`, `LaunchResult.jsx`, `SellPanel.jsx`, `HistoryPanel.jsx`, `ActivityPanel.jsx` (the last two copied and trimmed)
- Create: `frontend/src/lib/launchForm.js`, `frontend/src/lib/launchForm.test.js`
- Modify: `frontend/src/pages/LaunchPage.jsx`

**Interfaces:**
- Consumes: `api.*` (Task 20); `shared/inputLimits`, `shared/feeRoute`, `shared/units`, `shared/supplyShare`.
- Produces:
  - **`rowOptions(menu, quote)`** → `{ tiers: number[], windows: number[] }` for that quote's enabled rows.
  - **`formErrors(form)`** → `string[]`, the shared validators run as you type.
  - **`preflightBody(form, wallets)`** → the POST body Task 17 expects.

**Launch form:**
- **Token details:** name, symbol, description, Telegram / X / Discord / website links, and the logo, which uploads on select and shows its `ipfs://` URI.
- **Market:**
  - the quote (from the app state, changeable here);
  - the fee tier and anti-snipe window: selects limited by `rowOptions`. Window labels read "None", "5 s", "5 min" and so on, with help text: "Buys inside the window pay up to 99%; the wallet buys wait for it to end";
  - supply (empty = default 1,000,000,000).
- **Fee route** (`FeeRouteField`): Dev wallet (default) / Another address / Holders / Split.
  - The split editor has 2-4 rows of address-or-HOLDERS plus a share, totalling 10,000.
  - Holders and Split show the red warning: "This fixes the fee route and the fee for good. It can never be changed."
- **The creator's first buy** (in the quote), with its cap shown: "at most 10% of supply".
- **Wallet buys:** one row per bundle wallet with an amount and Split evenly; slippage (default 1%); "Approve for selling after each buy" (default on).

**Preflight button:** shows `PreflightPlan` with:
- the predicted token address;
- the row (quote, tier, window);
- the fee route, plus "locks the fee" when it does;
- the first buy (amount → tokens, % of supply);
- each wallet's buy (amount → tokens, % of supply, "estimate" when there is a window);
- **the team's total share of supply, in bold**;
- the cost in HYPE and the time estimate;
- warnings in amber, errors in red.

LAUNCH + BUY is disabled while there are errors.

**The arm switch, then LAUNCH + BUY:** the copied confirm `Modal` restates the token, the row, the first buy, the team share and DRY RUN on/off. It then calls `api.launch(planId)`.

**`LaunchResult`:** `usePollJob(api.launchJob, id)` drives:
- the launch status, with its transaction hash and the token address once it lands;
- the window countdown (`job.data.windowRemaining`);
- per-wallet buy and approval statuses with their errors;
- the final tokens and the team share;
- **Resume** when the job is `failed | stopped | needs-reconcile`;
- in dry run, the banner "DRY RUN: the launch was signed, not sent; wallet buys run only after a real launch".

**Sell panel:**
- the token (prefilled from the last launch);
- wallet checkboxes, including the dev wallet;
- percent (a slider plus quick buttons for 25/50/100);
- recipient: Dev wallet (default) / Each wallet;
- slippage;
- **Start**, **Stop** and **Resume**;
- per-wallet statuses with the amount received.

**History and Activity:** copied and trimmed: launches (token, name, time, link to montramarkets.xyz) and the activity log.

- [ ] **Step 1: Write the failing helper tests**

`frontend/src/lib/launchForm.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { rowOptions, formErrors, preflightBody } from './launchForm.js';

const HYPE = '0x0000000000000000000000000000000000000000';
const MENU = { rows: [
  { id: 0, quote: HYPE, tierPct: 1, window: null, enabled: true },
  { id: 1, quote: HYPE, tierPct: 2, window: null, enabled: true },
  { id: 2, quote: HYPE, tierPct: 1, window: { seconds: 5 }, enabled: true },
  { id: 3, quote: '0x00000000000000000000000000000000000000aa', tierPct: 5, window: null, enabled: true },
] };

test('rowOptions narrows to the quote', () => {
  assert.deepEqual(rowOptions(MENU, HYPE), { tiers: [1, 2], windows: [0, 5] });
});

test('formErrors runs the shared validators', () => {
  assert.match(formErrors({ name: '', symbol: 'X', description: '', socials: {}, supplyTokens: '', feeRoute: { kind: 'dev' } }).join(), /name/i);
  assert.match(formErrors({ name: 'A', symbol: 'X', description: '', socials: {}, supplyTokens: '', feeRoute: { kind: 'address', address: '0x000000000000000000000000000000000000dEaD' } }).join(), /dead/i);
});

test('preflightBody carries every field Task 17 reads', () => {
  const body = preflightBody({ name: 'A', symbol: 'A', description: '', socials: {}, logoURI: 'ipfs://x', supplyTokens: '', quote: HYPE, tierPct: 1, windowSec: 0, feeRoute: { kind: 'dev' }, firstBuy: '1', buys: { w1: '0.1', w2: '' }, slippageBps: 100, approveAfterBuy: true }, [{ id: 'w1' }, { id: 'w2' }]);
  assert.deepEqual(body.buys, [{ walletId: 'w1', amount: '0.1' }]);
  for (const k of ['name', 'symbol', 'logoURI', 'quote', 'tierPct', 'windowSec', 'feeRoute', 'firstBuy', 'slippageBps', 'approveAfterBuy']) assert.ok(k in body, k);
});
```

- [ ] **Step 2: Implement `lib/launchForm.js`, run the tests (PASS), then build the components and wire `LaunchPage.jsx`**

```js
import limits from '../../../shared/inputLimits.js';
import fee from '../../../shared/feeRoute.js';

export function rowOptions(menu, quote) {
  const rows = (menu.rows || []).filter((r) => r.enabled && r.quote.toLowerCase() === String(quote).toLowerCase());
  return {
    tiers: [...new Set(rows.map((r) => r.tierPct))].sort((a, b) => a - b),
    windows: [...new Set(rows.map((r) => (r.window ? r.window.seconds : 0)))].sort((a, b) => a - b),
  };
}

export function formErrors(form) {
  const route = fee.routeFor(form.feeRoute || { kind: 'dev' });
  return [...limits.validateLaunchInput(form), ...fee.validateFeeRoute(route)];
}

export function preflightBody(form, wallets) {
  const { buys = {}, ...rest } = form;
  return { ...rest, buys: wallets.filter((w) => buys[w.id] && Number(buys[w.id]) > 0).map((w) => ({ walletId: w.id, amount: buys[w.id] })) };
}
```

Match the import style to whatever the copied Vite plugin supports, as in Task 21.

- [ ] **Step 3: Check it in the browser (dry run)**

With the Task 21 wallets:
1. Fill the form for HYPE / 1% / no window / no first buy / one 0.01 buy.
2. Upload a small PNG. This posts to Montra's keyless metadata API. Use a 64×64 test image, or skip it and paste an `ipfs://` URI.
3. Press Preflight.

Expected: the plan shows the predicted token. Errors say the wallets lack HYPE, because they are unfunded and that is fine. In the dry run nothing is broadcast. Build: `cd frontend && npm run build` succeeds.

- [ ] **Step 4: Commit**

```bash
git add frontend
git commit -m "feat(ui): Launch page (form, preflight plan, arm + launch, live result, sell, history)"
```

---

### Task 23: Live read-only checks, deployment files and the README

**Files:**
- Create: `backend/scripts/check-live.js`, `deploy/nginx.conf`, `ecosystem.config.js`
- Modify: `README.md`, and `backend/.env.example` if any key changed

**Interfaces:**
- Consumes: `createRpc` with `allowSend: false` (Task 4), `loadAddresses` (Task 8), `loadMenu` (Task 8), `listQuotes`, `latestBlock`, `L.simulateLaunch` / `L.buildLaunchParams` / `L.newSalt` (Task 9), `T.tokenView` / `T.quoteExactIn` (Task 10).
- Produces:
  - **`npm run check:live -- [--from 0xFundedEOA] [--token 0xMontraToken]`**, read-only. It prints:
    - the chain id (must be 99901), the RPC `/health` summary, and the registry addresses;
    - the menu summary (tiers, windows and enabled quotes);
    - with `--from`, a simulated HYPE 1% launch with no first buy: its predicted token and gas;
    - with `--token`, a 0.01 HYPE buy quote and its pool key.
  - Its RPC client is created with `allowSend: false`.

- [ ] **Step 1: Write `backend/scripts/check-live.js`**

```js
'use strict';
// Read-only. Its RPC client refuses every send and sign method.
const config = require('../src/config');
const { createRpc } = require('../src/rpc/client');
const { loadAddresses } = require('../src/montra/registry');
const { loadMenu } = require('../src/montra/rows');
const { listQuotes } = require('../src/montra/quotes');
const L = require('../src/montra/launch');
const T = require('../src/montra/trade');
const { HYPE } = require('../src/montra/abi');
const { findRow } = require('../src/montra/rows');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

(async () => {
  const rpc = createRpc({ url: config.readRpcUrl, allowSend: false });
  const chainId = Number(BigInt(await rpc.call('eth_chainId')));
  console.log(`chain ${chainId}${chainId === 99901 ? '' : '  <-- NOT ELYSIUM'}`);
  const health = await (await fetch(`${config.sendRpcUrl.replace(/\/+$/, '')}/health`)).json();
  console.log('rpc /health', JSON.stringify(health).slice(0, 300));
  const addrs = await loadAddresses(rpc, config.montraRegistry);
  console.log('registry', addrs);
  const menu = await loadMenu(rpc, addrs.factory);
  const on = menu.filter((r) => r.enabled);
  console.log(`menu: ${on.length} enabled rows; tiers ${[...new Set(on.map((r) => r.tierPct))].join('/')}%; windows ${[...new Set(on.map((r) => (r.window ? r.window.seconds : 0)))].join(', ')} s`);
  console.log('quotes', (await listQuotes(rpc, addrs)).map((q) => q.symbol).join(', '));
  const from = arg('--from');
  if (from) {
    const row = findRow(menu, { quote: HYPE, tierPct: 1, windowSec: 0 });
    const params = L.buildLaunchParams({ name: 'check', symbol: 'CHK', metadataURI: 'ipfs://check', logoURI: 'ipfs://check', description: '', socials: {}, configId: row.id, supply: 0n, salt: L.newSalt(), feeRecipients: [], feeShares: [], firstBuyAmount: 0n, firstBuyMinOut: 0n });
    const sim = await L.simulateLaunch(rpc, { factory: addrs.factory, from, params, value: 0n });
    const gas = await L.estimateLaunchGas(rpc, { factory: addrs.factory, from, params, value: 0n });
    console.log('simulated launch', sim, 'gas limit', gas.toString());
  }
  const token = arg('--token');
  if (token) {
    const v = await T.tokenView(rpc, addrs.lens, token);
    const out = await T.quoteExactIn(rpc, addrs.router, { key: v.key, zeroForOne: T.buyDirection(v.quoteIsCurrency0), amountIn: 10n ** 16n });
    console.log('pool key', v.key, '0.01 quote buys', out.toString());
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
```

Run: `cd backend && node scripts/check-live.js`.
Expected:
- chain 99901, and `/health` JSON;
- the registry addresses, including the factory `0x38D3…cD15` and the router `0xc6E9…3A157` (the values from the facts sheet);
- tiers 1/2/3/5/10%;
- the quotes listed.

Then run with `--token 0xd12609ddb1cd18280c7c14fb2cb5091cfea37f2d` (LiquidV) and expect a non-zero quote. Both runs only read.

- [ ] **Step 2: Write `ecosystem.config.js` and `deploy/nginx.conf`**

`ecosystem.config.js`:
```js
const path = require('path');

module.exports = {
  apps: [{
    name: 'montra-launcher',
    script: 'server.js',
    cwd: path.join(__dirname, 'backend'),
    instances: 1,
    // Never cluster: two processes would hand out the same nonces.
    exec_mode: 'fork',
    autorestart: true,
    max_memory_restart: '400M',
    env: { NODE_ENV: 'production' },
    out_file: path.join(__dirname, 'logs/out.log'),
    error_file: path.join(__dirname, 'logs/err.log'),
    time: true,
  }],
};
```

`deploy/nginx.conf`: copy the generic parts of the old console's nginx file, per the manifest (TLS, basic auth, `proxy_pass http://127.0.0.1:3100`, proxy timeouts, body size 3 MB for logos). Use `server_name YOUR_HOSTNAME;` and certificate paths under `/etc/letsencrypt/live/YOUR_HOSTNAME/`. Include no dApp blocks and no old hostnames.

- [ ] **Step 3: Complete `README.md`**

Sections:
- **What it is:** two pages, Transfer and Launch.
- **The constraint:** Montra's RPC carries only Montra's own transactions; the pacing, with its numbers; why the wallet buys follow the launch instead of riding in its block.
- **Quick start:** `npm install`, `cp backend/.env.example backend/.env`, `npm run dev`, `npm test`, `npm run check:live`.
- **Going live:**
  1. `DRY_RUN=false`, `KEYSTORE_PASSPHRASE`, `API_KEY`;
  2. deposit HYPE to the dev wallet from a plain HyperEVM EOA;
  3. Transfer → Fund;
  4. Launch → Preflight → arm → LAUNCH + BUY.
- **The first live run must be a tiny test,** with these exact settings: HYPE quote, 1% tier, no window, a first buy of 0.001 HYPE, 1-2 wallet buys of 0.001 HYPE, about $0.05 of gas in all. Do it once before anything larger, and only with the owner's go-ahead.
- **Security:** keystore, archive, API key, `127.0.0.1`, nginx; `data/` and `.env` gitignored; signed transactions never leave the server.
- **Multiple users:** `npm run user:*`.
- **Recovering a deleted wallet:** `npm run archive:*`.
- **Deploy on Ubuntu:** pm2 and nginx.
- **What is deliberately not here:** no Relay or wallet "seasoning", no disperser or custom contracts, no take-profit page yet, no fee claiming yet.

- [ ] **Step 4: Run every test, then the build**

Run: `npm test` at the root, then `npm run build`. Expected: all PASS, and the build succeeds.

- [ ] **Step 5: Commit**

```bash
git add backend/scripts/check-live.js deploy ecosystem.config.js README.md backend/.env.example
git commit -m "chore: read-only live checks, pm2 + nginx deployment files and the full README"
```
