# pons-launcher → montra-launcher: copy manifest

Written 2026-11-28, read-only, from `D:\projects\pons-launcher` at commit `661bf99` (clean working tree, the same commit as [pons-launcher-port-map.md](pons-launcher-port-map.md)). Nothing in pons-launcher was modified, and nothing has been copied yet. This file says exactly what to copy and what to change. It implements [the console design](../superpowers/specs/2026-11-27-montra-launcher-console-design.md), especially §3 (architecture), §8 (persistence) and §12 (testing).

## 0. How to use this manifest

- **Line numbers are pons-launcher's**, at `661bf99`, and line counts are `wc -l`. Copy the file first, then apply its edits **bottom-up**, so the earlier numbers stay valid while you work.
- **The destination** is the same relative path under `D:\projects\montra-launcher` unless a row says otherwise.
- **Classes:**

| Class | Meaning |
| --- | --- |
| copy as is | byte-identical |
| copy and edit | renames and string changes only, no logic change |
| copy and trim | delete the listed ranges and change the listed lines; the rest is verbatim |
| rewrite | write new code; keep only the named patterns and line ranges |
| lift | copy only the named line ranges into a new file |
| not copied | leave it behind |

- **Never copy** `backend/data/*` (keystores, archive, `users.json`, `activity.json`), `backend/.env`, `logs/`, `.playwright-mcp/`, `.superpowers/`, `package-lock.json` or `frontend/dist/`. Spec §13 requires a fresh keystore and passphrase. An old pons keystore would also bring 21 roles that no longer exist (§2.1), and their wallets would be unreachable.
- **Sections:**
  - §1: the global rules and the cross-file contracts every section relies on.
  - §2: the backend.
  - §3: the frontend shell, build and shared pieces.
  - §4: the frontend panels and helpers.
  - §5: `shared/`, the root files and deploy.
  - §6: the test commands.
  - §7: the checklist, one row per file.

## 1. Global rules

### 1.1 Banned strings, and the rebrand test

Spec §12's rebrand test fails on `pons`, `ponsfamily`, `Robinhood`, `rhbond`, `4663` and `WETH`, case-insensitive, anywhere outside `docs/`. **A plain case-insensitive substring match is unusable**, because `pons` is inside "response", "responses" and "responsive", and these appear in kept files:

- `frontend/src/api.js` 60, 86 and 113;
- `styles.css` 3190;
- `ResultPanel.jsx` 158;
- `backend/src/store/activity.js` 87.

Hex strings (hashes, salts, test vectors) can also contain `4663` by chance. Use this pattern for the test, and for the per-file checks in this manifest:

```js
/(?<![a-z])pons|robinhood|rhbond|\b4663\b|weth/i
```

- **Scope:** every tracked file except `docs/**`, `node_modules/**`, `dist/**`, `data/**` and `.git/**`.
- **What it still catches:** `(?<![a-z])` still matches `pons-launcher`, `PonsLaunchFactory`, `SHOW_PONS_V1` (the `_` is not a letter) and `ponsfamily`. `\b4663\b` still matches `CHAIN_ID=4663`.
- **Every real hit is listed by line** in the file sections below.

**ETH.** Where "ETH" means the gas token, it becomes "HYPE":

- in UI text and log text;
- in identifiers: `balanceEth` → `balanceHype`, `amountEth` → `amount` or `amountHype`, `eth()` → `hype()`, `buyGasEth` → `buyGasHype`, and so on.

ethers' `formatEther`/`parseEther` and the JSON-RPC names `eth_*` stay. HYPE has 18 decimals, so the unit helpers are unchanged.

ETH is not part of the spec's failing test, so check kept files by hand with `grep -nE '\bETH\b|[a-z]Eth\b|Eth[A-Z]|\beth\(' <file>`. It should return nothing outside comments that cite pons history.

### 1.2 Renames used across files (both halves must agree)

| pons-launcher | montra-launcher | Where |
| --- | --- | --- |
| `[pons-launcher]` log prefix | `[montra-launcher]` | `server.js`, `keystore.js:532`, `activity.js:102`, `routes/wallets.js:311,393`, `scripts/archive.js:184` |
| `name: 'pons-launcher'` in `/api/health` | `'montra-launcher'` | `server.js:69` |
| npm package names `pons-launcher` (root **and** backend) and `pons-launcher-frontend` | `montra-launcher`, `montra-launcher-backend`, `montra-launcher-frontend` | the three `package.json` files |
| pm2 app `pons-launcher` | `montra-launcher` | `ecosystem.config.js:6` |
| nginx `auth_basic "pons-launcher"` | `"montra-launcher"` | `deploy/nginx.conf:24` |
| `sessionStorage['pons-launcher.apiKey']` | `montra-launcher.apiKey` | `api.js:17` |
| `localStorage['pons-launcher.theme']` | `montra-launcher.theme` | `main.jsx:24`, `ThemeToggle.jsx:17` |
| `localStorage['pons-guide-open']` | `montra-guide-open` | `Guide.jsx:12` |
| window event `pons:notice` | `montra:notice` | `api.js:54`, `Toaster.jsx:8,30,31` |
| framer `layoutId="pons-here"` | `montra-here` (a prop, one per page) | `Sequence.jsx:39`, `styles.css:1816` |
| vite plugin `pons-shared-commonjs` | `shared-commonjs` | `vite.config.js:22` |
| sidebar brand `pons·launcher` | `montra·launcher` | `App.jsx:785` |
| test temp-dir prefixes `pons-keystore-`, `pons-archive-`, `pons-users-`, `pons-auth-`, `pons-activity-`, `pons-history-`, `pons-archive-routes-`, `pons-activity-admin-` | `montra-…` | first lines of each test, listed per file in §2 |
| backup file tag `{n}pcs-V1-…` / `-V2-` | `{n}pcs-MONTRA-…` | `backupScope.js:101` (§3) |

### 1.3 Roles

The keystore keeps exactly two roles:

- `dev`: a singleton per user. It signs the launch, makes the first buy and funds the bundle.
- `bundle`: at most `MAX_WALLETS`, default 25.

`wallets/variants.js` (backend, 94 lines, 9 test cases) and `frontend/src/variant.js` (48 lines, 6 cases) are **not copied**. Every `rolesFor(x).dev` becomes the literal `'dev'`, and `.bundle` becomes `'bundle'`. Every `variant` parameter, body field and `?variant=` query string is deleted.

**The trap:** `keystore.add()` stores any unknown role as `'bundle'` (`keystore.js:398`). After the trim, a request for `role: 'v2dev'` silently makes a bundle wallet. A test that seeds "foreign" wallets silently seeds bundle wallets instead. §2.9 adds an explicit role check to the routes for this reason, and §2.9(e) rewrites the backup test's seed.

### 1.4 Data paths (all gitignored)

Every copied module writes under `backend/data/` by default:

- `config.keystorePath`, `historyPath` and `usersPath` default to `backend/data/…`;
- the archive and the activity log are written beside them.

The job records of spec §8 (`data/jobs/<user>/<id>.json`) should be derived the same way, from `path.dirname(config.historyPath)`.

`D:\projects\montra-launcher\.gitignore` already has `data/` (it matches at any depth, so `backend/data/`), `*.keystore.json`, `.env`, `dist/` and `logs/`. Nothing else is needed.

Note that `data/` also ignores any future folder called `data` inside `src/`. Don't name a source folder `data`.

### 1.5 Cross-file contracts fixed by this manifest

These are the names §2, §3 and §4 rely on. The new modules (`wallets/balances.js`, `jobs/*`, `routes/health.js`, `shared/supplyShare.js`) must produce them.

1. **`GET /api/wallets`:**
   - **Query:** `?quote=0x…&token=0x…`, both optional. A quote that is not enabled is ignored, never rejected.
   - **Answer:** `[{ id, address, label, role, createdAt, balanceWei, balanceHype, quoteBalanceRaw, quoteBalance, tokenBalanceRaw, tokenBalance }]`.
   - Amounts are decimal strings, and **null means "unread"**, never "0". That is the pons rule from `funding.js:67-68`.
   - **Never key material.**
2. **`GET /api/health`:**
   - **Answer:** `{ name, dryRun, chainId, registry, explorer, apiKeyRequired, multiUser, user, admin, maxWallets, defaultSlippageBps, addresses, rpc: { sendsEnabled, reason, breaker, checkedAt } }`.
   - It is registered **directly on `app` in `server.js`** with one **synchronous** handler, which reads cached registry and RPC state. `activity.admin.test.js` calls it that way (§2.9(e)).
   - `explorer` is `''` until an Elysium explorer is configured. No explorer URL appears in `docs/montra/llms-full.txt` or `api-config-2026-11-27.json`. Links are hidden when it is empty.
3. **`POST /api/wallets/backup`:**
   - **Request:** `{ confirm: true, role?: 'dev'|'bundle', walletIds?: string[] }`, with no `variant`.
   - **Answer:** `{ exportedAt, chainId, count, scope: 'all'|'dev'|'bundle'|'selected', note, warning, wallets: [{ id, address, label, role, createdAt, privateKey }] }`.
4. **The history record** (`store/history.js` `record()`, written by `jobs/launch.js`, read by `HistoryPanel`):
   - `{ at, dryRun, token, poolId, configId, quote, quoteSymbol, splitter, salt, params, firstBuyAmount, firstBuyOut, walletBuyTotal, launch, buys }`;
   - `buys[]` is `{ walletId, address, status: 'confirmed'|'reverted'|'failed'|'simulated', hash, tokens, bps }`.
5. **The activity kinds:** `fund`, `sweep`, `sell`, `launch`, `wallets`, `export` and `admin`. `deploy` is gone. ActivityPanel's filter chips equal this list, without `admin`.
6. **The sweep result legs:** each per-wallet result is `{ walletId, address, token?: {hash}, quote?: {hash}, hype?: {hash}, error?, skipped? }`. `summariseTransfers` counts a wallet as sent when any leg has a hash (§2.7).
7. **The body size:**
   - The logo rides in the `POST /api/launch/preflight` body as a data URL (§3, LogoField). 2 MB becomes about 2.7 MB in base64.
   - Set `express.json({ limit: '4mb' })` (§2.12) and nginx `client_max_body_size 4m;` (§5.5).
8. **The step module:**
   - `frontend/src/components/stepPlan.js` is the trimmed `quoteAsset.js` (§4). It also receives `resolveSteps(plan)`, the state machine lifted from `App.jsx:661-664` and `702-748` (§3). One module, one test file, `stepPlan.test.js`.
   - The steps are `dev → wallets → fund` on the Transfer page and `launch → sell` on the Launch page, numbered 1-5 across both. The sweep is an unnumbered panel after Fund.
9. **The rows** (owned by App, shared by both pages):
   - Each row is `rows[walletId] = { fund, fundQuote, buy }`.
   - WalletsPanel (Transfer page) edits both Fund and Buy; LaunchForm (Launch page) reads Buy.
10. **The share object** (`shared/supplyShare.js`, read by WalletsPanel and Share):
    - `share.buys[] {key, estBps}`, `share.dev {estBps, estTokens}`, `share.exact`;
    - `share.bundle {bps, amount, tokens}`, `share.total {amount, bps}` and `share.quoteSymbol`.

### 1.6 Open items: routes and keys the copied code needs that spec §9/§10 does not list

| Item | Needed by | Recommendation |
| --- | --- | --- |
| `GET /api/users` (admin-only ids and names) | ActivityPanel's admin selector, `activity.admin.test.js` (2 cases) | keep it in `routes/wallets.js` (§2.9 K9) and add it to spec §9 |
| `GET /api/launches?limit=` | HistoryPanel (§3) | already in spec §9 as `GET /launches`. Serve it from the new `routes/launch.js` as `historyFor(req.user.id).list(limit)` |
| `GET /api/gas` → `{ buyGasHype, sellGasHype }` | WalletsPanel's per-wallet gas reserve (§4) | add to `routes/montra.js` |
| a sell-candidates list (pons `GET /sellable`) | SellPanel (§4) | add `GET /sell/candidates`: this user's launches from history, intersected with the bundle's token balances, checked against `TokenLaunched.creator` ∈ `ks.ownedAddresses()` |
| `GET /transfer/fund`, `GET /transfer/sweep`, `GET /sell`, each returning the caller's latest job | FundPanel, SweepPanel and SellPanel, after a tab reopens | add them |
| `ARCHIVE_MAX` (100) | `keystore.js` `MAX_ARCHIVED`; `archive.test.js:315` asserts 100 | add to spec §10 |
| `ADMIN_USERS` | `users.isAdmin`, `activity.js` | add to spec §10 |
| `EXPLORER_URL` (default empty) | `/api/health` `explorer`, the explorer links in the frontend | add to spec §10 |
| `KEYSTORE_PATH`, `HISTORY_PATH`, `USERS_PATH` | config defaults under `backend/data/`; every test overrides them | read by config, deliberately not in `.env.example` |

## 2. Backend

Source root is `D:\projects\pons-launcher\backend`, and the destination is `D:\projects\montra-launcher\backend`. Each module's "config keys" list is what the new `config.js` must export **under the same property names** (§2.13).

### 2.1 `backend/src/wallets/keystore.js` (the keystore and the wallet archive)

- **(a)** `backend/src/wallets/keystore.js`, 860 lines. **Class: copy and trim.** Only the role sets and two strings change. Spec §8 says "copied unchanged".

  **There is no separate archive module.** Spec §3's "archive (copied)" is this file, plus the CLI `scripts/archive.js` (§2.3) and the tests `wallets/archive.test.js` and `routes/wallets.archive.test.js`. The archive code in this file:

  | Lines | What |
  | --- | --- |
  | 15-25 | header |
  | 37-69 | `MAX_ARCHIVED` |
  | 229-244 | `archivePathFor` |
  | 246-341 | `vault()`, the shared encryption |
  | 345-347 | `bin` |
  | 459-469 | `archiveView` |
  | 471-541 | `remove`, archive and evict |
  | 543-546 | `archived` |
  | 548-584 | `ownedAddresses` |
  | 586-632 | `restore` |
  | 634-649 | `purge` |
  | 663-682 | `exportArchivedKey` |
  | 758-762 | `_reset` |
  | 813-818 | `adoptLegacy` moves the archive |

  All of it is copied unchanged.

- **(b) Exports** (`module.exports`, 836-860):

| Export | Signature | Contract |
| --- | --- | --- |
| `keystoreFor` | `(userId = 'default') => Store` | Memoised per-user store. `'default'` reads `config.keystorePath`; any other id reads `wallets.<id>.keystore.json` beside it. The id must already be a `users.slug()`, and it is not re-sanitised. |
| `adoptLegacy` | `(userId) => boolean` | Renames the default keystore, its archive and `launches.json` to `userId`. Throws on a non-slug id; returns `false` when there is nothing to adopt or the target exists. |
| `archivePathFor` | `(userId) => string` | `wallets.archive.keystore.json` for `'default'`, otherwise `wallets.archive.<id>.keystore.json`, in the keystore's directory. |
| `MAX_ARCHIVED` | `number` | `max(1, round(config.archiveMax))`, default 100. Past it, a delete **destroys** the oldest archived key. |
| `list`, `generate`, `importKeys`, `remove`, `archived`, `ownedAddresses`, `restore`, `purge`, `signer`, `exportKey`, `exportArchivedKey`, `exportAll`, `devWallet`, `bundleWallets` | same as the Store methods below | Bound to the `'default'` user. |
| `_reset` | `() => void` | Test seam: clears every memoised instance. |

  **Store methods** (`build()`, 343-784). Every view out of the module is `publicView = { id, address, label, role, createdAt }`, with no key material.

| Method | Signature | Contract |
| --- | --- | --- |
| `list` | `() => publicView[]` | Every live wallet, never keys. |
| `generate` | `(count, { label, role } = {}) => publicView[]` | `count` fresh secp256k1 keys from `crypto.randomBytes`, with one file write. Throws on a singleton clash. |
| `importKeys` | `(privateKeys, { label, role } = {}) => publicView[]` | Trims each key and adds `0x`. Throws when an address is already in the keystore, naming its role. |
| `remove` | `(id) => { removed, archived: true, address, evicted: archiveView[] }` | Re-encrypts the key into the archive (archive first, then live), evicts the oldest `deletedAt` past `MAX_ARCHIVED` with a `console.warn`, and returns what it evicted. **The caller must log each evicted address.** |
| `archived` | `() => archiveView[]` | `{ id, address, label, role, createdAt, deletedAt }`, newest first. |
| `ownedAddresses` | `() => string[]` | Live ∪ archive checksummed addresses, deduplicated, with no decryption. It is the provenance set for the sell gate. |
| `restore` | `(id) => publicView` | Archive → live. Refuses an address already live and a second `dev`, and checks that the key derives its address. |
| `purge` | `(id) => { purged, address }` | Destroys an archived key. |
| `signer` | `(id, provider?) => ethers.Wallet` | Connected when a provider is given. |
| `exportKey` | `(id) => { address, privateKey }` | The caller gates it behind a confirm. |
| `exportArchivedKey` | `(id) => { address, privateKey }` | Read-only from the archive. Checks the key against its address. |
| `exportAll` | `() => (publicView & { privateKey })[]` | Every live key. |
| `devWallet` | `() => publicView` | Throws "no dev wallet in the keystore…" when there is none. |
| `bundleWallets` | `() => publicView[]` | The wallets with role `'bundle'`. |
| `setRole` | `(id, role) => publicView` | Throws on an unknown role or a singleton clash. Not reachable over HTTP after §2.9. |
| `walletWithRole` / `walletsWithRole` | `(role) => publicView \| null` / `(role) => publicView[]` | Lookups by role. |
| `_reset` | `() => void` | Drops both vaults' caches and derived keys. |

- **(c) Imports:**
  - `crypto`, `fs`, `path` (node) and `ethers` (`Wallet`, `getAddress`);
  - `../config` (new; must provide the keys below);
  - `../store/history` (copied, §2.8; used only for `history.pathFor` in `adoptLegacy`).

  Nothing is imported from a module that is not copied.

- **(d) Edits, bottom-up:**
  1. **Line 532:** `` `[pons-launcher] ARCHIVED KEY EVICTED — …` `` → `` `[montra-launcher] ARCHIVED KEY EVICTED — …` `` (banned). `archive.test.js:350` matches on `ARCHIVED KEY EVICTED` only, so it still passes.
  2. **Lines 730-731 (comment):** "moving INTO dev, v2dev or v2funding fails" → "moving INTO dev fails". This one is optional.
  3. **Lines 702-709:** replace the stray v1/v2 comment (indented at column 0) with `  // The dev wallet: one per user (SINGLETON_ROLES). It signs the launch and funds the bundle.`
  4. **Line 417:** delete the stray one-line JSDoc `/** Generate \`count\` fresh wallets. Robinhood Chain is EVM — plain secp256k1. */` (banned: Robinhood). The real doc block for `generate` follows at 418-435.
  5. **Lines 177-203:** replace them (the v3main comment and `SINGLETON_ROLES` with 13 entries) with:
     ```js
     // One dev wallet per user: it signs the launch and is the funding source, and a
     // second one would make "the dev wallet" ambiguous.
     const SINGLETON_ROLES = new Set(['dev']);
     ```
     This removes 12 singletons: `v2dev`, `distdev`, `distfunding`, `v2funding`, `v3dev`, `v3main`, `v5dev`, `v6dev`, `v6main`, `v7dev`, `v7main`, `v8main`.
  6. **Lines 103-176:** replace them (the role-history comment and `ROLES` with 23 entries) with:
     ```js
     // The only two roles (spec §3). 'dev' signs the launch, makes the creator's first
     // buy and funds the bundle; 'bundle' wallets buy after the launch lands, at most
     // MAX_WALLETS of them (checked in routes/wallets.js). add() stores an unknown role
     // as 'bundle' and setRole() refuses one, so callers must validate the role first.
     const ROLES = new Set(['dev', 'bundle']);
     ```
     This removes 21 roles: `v2dev`, `v2bundle`, `distdev`, `distfunding`, `distbundle`, `v2funding`, `v3dev`, `v3main`, `v3bundle`, `v4master`, `v4seed`, `v5dev`, `v5bundle`, `v6dev`, `v6main`, `v6bundle`, `v7dev`, `v7main`, `v7bundle`, `v8main`, `v8bundle`.
  7. **Optional comment refresh** (no banned strings, but it cites dropped tabs; the code is unchanged): 56-67 (one archive "shared by every tab", the V4 seed example), 80-86 ("a V1 launch"), 372-376, 385-387, 391-397, 420-428 ("the V4 runner", "a V1 launch") and 664-668 ("V4 exporting…").
  - **ETH:** the only `ETH` words (167, 199, 200) are inside the deleted ranges. `restore()` line 605 hard-codes the `dev` singleton check; leave it as it is.
  - **Config keys:**

  | Property | Env | Default | Used for |
  | --- | --- | --- | --- |
  | `keystorePassphrase` | `KEYSTORE_PASSPHRASE` | `null` | |
  | `keystorePath` | `KEYSTORE_PATH` | `backend/data/wallets.keystore.json` | |
  | `archiveMax` | `ARCHIVE_MAX` | 100 | |
  | `historyPath` | `HISTORY_PATH` | | `adoptLegacy` |

- **(e) Tests:** see §2.2.
- **(f) Writes** (mode `0600`, atomically through a `<file>.tmp` sibling and a rename):
  - `backend/data/wallets.keystore.json`, or `wallets.<user>.keystore.json`;
  - `backend/data/wallets.archive.keystore.json`, or `wallets.archive.<user>.keystore.json`.

  `adoptLegacy` also renames `launches.json` → `launches.<user>.json`. All of these are covered by `data/` and `*.keystore.json` in `.gitignore`.

### 2.2 Keystore and archive tests

| File | Lines, cases | Class | Edits | Cases deleted |
| --- | --- | --- | --- | --- |
| `src/wallets/keystore.test.js` | 169, 15 | copy and edit | Line 10: `'pons-keystore-'` → `'montra-keystore-'` (banned). Sets `KEYSTORE_PATH`, `KEYSTORE_PASSPHRASE` and `HISTORY_PATH` to a temp dir before requiring `./keystore` and `../store/history` (both copied). | none (15 kept) |
| `src/wallets/keystore.atomic.test.js` | 65, 1 | copy as is | none | none |
| `src/wallets/keystore.roles.test.js` | 52, 4 | copy and trim | Lines 3-7, the header: "Only 'dev' and 'bundle' are roles; anything else falls back to bundle rather than being stored raw." Line 28: `['bundle', 'v2dev', 'v2funding', 'v2bundle']` → `['dev', 'bundle']`. **Add** one case: `test('a dropped role is not a role', () => { const ks = freshKeystore(); const [w] = ks.generate(1, { role: 'v2dev' }); assert.equal(w.role, 'bundle'); assert.throws(() => ks.setRole(w.id, 'v2bundle'), /unknown role/); });` | "v2 wallets do not appear among v1 bundle wallets" (34-40); "the v2 singletons are singular" (48-52; the dev singleton is covered by `keystore.test.js` "allows only one dev wallet"). 2 kept + 1 new. |
| `src/wallets/archive.test.js` | 437, 15 | copy and edit | Line 24: `'pons-archive-'` → `'montra-archive-'` (banned). Line 196, comment: "See evm/v2/holdings.js." → "See the sell-candidates reader." Line 315 asserts `MAX_ARCHIVED === 100`, so run it with `ARCHIVE_MAX` unset. | none (15 kept) |

### 2.3 `backend/scripts/archive.js`

- **(a)** 225 lines. **Class: copy and edit.**
- **(b)** No exports. It is a CLI: `archive:list [-- --user <name>]`, `archive:restore -- <id> [--user <name>]` and `archive:purge -- <id> --confirm [--user <name>]`. It never prints key material. Internal functions:
  - `usage()`;
  - `parse(argv) => { positional, flags }` (`--user` takes a value; a missing value becomes `true` and is refused);
  - `archiveOf(userId)`;
  - `elsewhere(userId)` (the "pass --user" hint);
  - `when(iso)`;
  - `list(userId)` (prints the cap and how many deletes remain);
  - `restore(userId, id)` (logs a `wallets` activity entry);
  - `purge(userId, id, confirmed)` (requires `--confirm`; logs a `wallets` activity entry);
  - `main()`, which refuses to run without `KEYSTORE_PASSPHRASE`.
- **(c) Imports:** `../src/config`, `../src/wallets/keystore`, `../src/store/activity` and `../src/users/users`. All are copied.
- **(d) Edits:**
  - Line 184: `[pons-launcher] ARCHIVED KEY PURGED` → `[montra-launcher] ARCHIVED KEY PURGED` (banned).
  - Line 76 and lines 88-89, comments: "exactly as deploy-contract.js resolves its dev wallet" and "the same trap deploy-contract.js avoids" name a script that is not copied. Drop both clauses.
  - Config key: `keystorePassphrase`.
  - npm scripts: `archive:list`, `archive:restore` and `archive:purge` (§2.14 and §5.3).
- **(e)** No tests of its own. The behaviour it calls is tested in `archive.test.js`.
- **(f) Writes:** through the keystore (the live and archive files) and `activity[.<user>].json`.

### 2.4 `backend/src/users/users.js`

- **(a)** 230 lines. **Class: copy as is.**
- **(b) Exports** (line 230):

| Export | Signature | Contract |
| --- | --- | --- |
| `enabled` | `() => boolean` | True once `users.json` holds a user. **Throws** on an unparseable file at a fresh boot. Once enabled, it stays enabled for the life of the process, even if the file is deleted or emptied. |
| `create` | `(name) => { user: {id, name, createdAt}, key }` | Slugged id; a 64-hex key returned **once**; only `sha256(key)` is stored. Refuses a duplicate. |
| `list` | `() => {id, name, createdAt}[]` | No hashes. |
| `remove` | `(name) => { removed }` | Throws "no user". |
| `findByKey` | `(key) => {id, name, createdAt} \| null` | Strings only, so an array or object from `?key=a&key=b` never matches. |
| `isAdmin` | `(userId) => boolean` | `config.adminUsers.includes(userId.toLowerCase())`, from the environment only. |
| `slug` | `(name) => string` | `/^[a-z0-9][a-z0-9-]{0,31}$/`. Refuses `default`, `con`, `prn`, `aux`, `nul`, `com1-9` and `lpt1-9`. |
| `_reset` | `() => void` | Test seam. |

- **(c) Imports:** `crypto`, `fs`, `path` and `../config`. `config.assertLiveReady` requires `./users/users` lazily (`config.js:444`); keep that require lazy to avoid a load-time cycle.
- **(d)** No edits and no banned hits. The comment at line 20 ("Task 3's") is harmless.
  - **Config keys:** `usersPath` (`USERS_PATH`, default `backend/data/users.json`) and `adminUsers` (`ADMIN_USERS`, a comma list, lowercased). `adminUsers` **must be a plain mutable array**: `activity.admin.test.js:73-76` empties it and pushes into it in place.
- **(e) Test:** `src/users/users.test.js`, 211 lines, 14 cases. **Copy and edit:** line 10, `'pons-users-'` → `'montra-users-'` (banned). All 14 are kept.
- **(f) Writes:** `backend/data/users.json`, mode `0600`, atomically through `users.json.tmp`.

### 2.5 `backend/scripts/user.js`

- **(a)** 51 lines. **Class: copy as is.**
- **(b)** No exports. It is a CLI:
  - `user:add -- <name> [--adopt]` prints the key once. `--adopt` calls `keystore.adoptLegacy`.
  - `user:list`.
  - `user:remove -- <name>`. The user's keystore stays on disk.
- **(c) Imports:** `../src/users/users`, and `../src/wallets/keystore` (lazily, for `--adopt` only). Both are copied.
- **(d)** No edits and no banned hits.
- **(e)** No tests.
- **(f) Writes:** `users.json`. With `--adopt` it renames the default keystore, archive and history.

### 2.6 `backend/src/middleware/auth.js`

- **(a)** 60 lines. **Class: copy as is.**
- **(b) Exports** (line 60):

| Export | Signature | Contract |
| --- | --- | --- |
| `identify` | `(req, res, next)` | Sets `req.user`. With no users it is a copy of `DEFAULT_USER`; otherwise it resolves `x-api-key` (or `?key=`) through `users.findByKey`, or answers **401** `{ error: 'invalid or missing API key' }`. It is mounted on all of `/api`. |
| `requireApiKey` | `(req, res, next)` | Single-tenant only: passes when `API_KEY` is unset (dev) or matches. A no-op in multi-user mode. |
| `requireAuthConfigured` | `(req, res, next)` | **403** unless users exist or `API_KEY` is set. Chain it after `requireApiKey` on every route that returns a private key. |
| `DEFAULT_USER` | `Object.freeze({ id: 'default', name: 'default' })` | |

- **(c) Imports:** `../config` and `../users/users`. Both are copied.
- **(d)** No edits and no banned hits. Comment line 8 says "Task 4"; it is harmless. Config key: `apiKey` (`API_KEY`).
- **(e) Test:** `src/middleware/auth.test.js`, 72 lines, 6 cases. **Copy and edit:** line 9, `'pons-auth-'` → `'montra-auth-'` (banned). All 6 are kept.
- **(f)** Writes nothing.

### 2.7 `backend/src/store/activity.js`

- **(a)** 205 lines. **Class: copy and edit.**
- **(b) Exports** (197-205):

| Export | Signature | Contract |
| --- | --- | --- |
| `activityFor` | `(userId = 'default') => { record(kind, summary, detail = {}) => entry \| null, list({ limit = 100, kind = null } = {}) => entry[], _path() }` | A per-user log, newest first, capped at `MAX_ENTRIES`. `record` **never throws**: it logs to stderr and returns `null`. Never key material. |
| `viewFor` | `(callerId, { user = null, limit = 100, kind = null } = {}) => { viewed, own, unknown, entries }` | The admin exception. A non-admin, or a non-string `user`, gets their own log; an unknown id gets `[]` and touches no file. An admin's view of another user writes one `admin` line into the admin's own log, coalesced within `ADMIN_VIEW_COALESCE_MS`. |
| `pathFor` | `(userId) => string` | `activity.json` for `'default'`, otherwise `activity.<id>.json`, in `dirname(config.historyPath)`. |
| `summariseTransfers` | `(results) => { wallets, sent, failed, results }` | Takes an array, or `{ results }`. |
| `MAX_ENTRIES` | `500` | |
| `ADMIN_VIEW_COALESCE_MS` | `60_000` | |
| `_reset` | `() => void` | Test seam. |

- **(c) Imports:** `fs`, `path`, `../config` and `../users/users`. All are copied.
- **(d) Edits, bottom-up:**
  - Line 193: `const sent = rows.filter((r) => r.hash || r.eth?.hash || r.tokens?.hash).length;` → `const sent = rows.filter((r) => r.hash || r.hype?.hash || r.quote?.hash || r.token?.hash).length;`. This is the sweep-leg contract in §1.5.6.
  - Line 102: `` `[pons-launcher] could not write activity log: …` `` → `` `[montra-launcher] …` `` (banned).
  - Line 90, JSDoc: `fund | sweep | sell | deploy | wallets | export | admin` → `fund | sweep | sell | launch | wallets | export | admin` (§1.5.5).
  - Lines 6-8, the header: drop "contract deployments".
  - Line 87 is a `respons*` false positive.
  - Config key: `historyPath` (its directory only).
- **(e) Test:** `src/store/activity.test.js`, 85 lines, 7 cases. **Copy and edit:**
  - Line 9: `'pons-activity-'` → `'montra-activity-'` (banned).
  - Line 81: `{ address: '0xa', eth: { hash: '0x1' } }` → `{ address: '0xa', hype: { hash: '0x1' } }`. This goes with the line-193 edit.
  
  All 7 are kept.
- **(f) Writes:** `backend/data/activity.json` or `activity.<user>.json`, as a plain (non-atomic) write capped at 500 entries.

### 2.8 `backend/src/store/history.js`

- **(a)** 86 lines. **Class: copy and trim.** Only the body of `record()` changes.
- **(b) Exports** (lines 77-86):

| Export | Signature | Contract |
| --- | --- | --- |
| `historyFor` | `(userId = 'default') => { record({ plan, result }) => entry, list(limit = 50) => entry[] }` | Per-user launch history, newest first. **Raw signed transactions are never stored.** Job records (spec §8) hold the signed bytes; history must not. |
| `pathFor` | `(userId) => string` | `config.historyPath` for `'default'`, otherwise `launches.<id>.json` beside it. |
| `record`, `list` | as above | Bound to `'default'`. |

- **(c) Imports:** `fs`, `path` and `../config`.
- **(d) Edits:** replace lines 39-59, the `entry` literal, with the contract in §1.5.4:
  ```js
      const entry = {
        at: new Date().toISOString(),
        dryRun: Boolean(plan.dryRun),
        token: result.token ?? plan.predicted?.token ?? null,
        poolId: result.poolId ?? plan.predicted?.poolId ?? null,
        configId: plan.row?.configId ?? null,
        quote: plan.row?.quote ?? null,
        quoteSymbol: plan.row?.quoteSymbol ?? 'HYPE',
        splitter: result.splitter ?? plan.predicted?.splitter ?? null,
        salt: plan.salt ?? null,
        params: plan.params, // name, symbol, metadataURI, supply, feeRoute
        firstBuyAmount: plan.firstBuyAmount ?? null,
        firstBuyOut: result.firstBuyOut ?? null,
        walletBuyTotal: plan.walletBuyTotal ?? null,
        launch: result.launch, // { hash, block, blockTime, status }
        buys: result.buys, // [{ walletId, address, status, hash, tokens, bps }]
      };
  ```
  - **Dropped fields:** `protocol` (41), `curve` (46), `launchConfigId` (49), `dexId` (50), `pairToken` (51), `devBuyEth` (53), `creatorTaxBps` (54), `totalBuyEth` (55) and `sameBlock` (58), together with the v1/v2 comments at 43-44 and 52.
  - **Banned hits:** none. `devBuyEth` and `totalBuyEth` go with the replaced lines.
  - **Config key:** `historyPath` (`HISTORY_PATH`, default `backend/data/launches.json`).
- **(e) Test:** `src/store/history.test.js`, 47 lines, 1 case. **Copy and trim:**
  - Line 9: `'pons-history-'` → `'montra-history-'` (banned).
  - Lines 15-32, `fakePlanAndResult`: `plan = { dryRun: true, predicted: { token: '0xTokenAddress', poolId: '0xpool' }, salt: '0xsalt', params: { name: 'X', symbol: 'X' }, row: { configId: 3, quote: '0x0000000000000000000000000000000000000000', quoteSymbol: 'HYPE' }, firstBuyAmount: '0.01', walletBuyTotal: '0.05' }` and `result = { token: '0xTokenAddress', poolId: '0xpool', launch: { hash: '0xlaunchhash' }, buys: [{ hash: '0xbuyhash', status: 'confirmed' }] }`.
  - Line 45: compare against `result.token` instead of `plan.token`.
  - Line 46: `aliceList[0].totalBuyEth, plan.totalBuyEth` → `aliceList[0].walletBuyTotal, plan.walletBuyTotal`.
  
  The 1 case is kept.
- **(f) Writes:** `backend/data/launches.json` or `launches.<user>.json`, as a plain write with no cap.

### 2.9 `backend/src/routes/wallets.js` (list, generate, import, delete, export, backup)

- **(a)** 1,027 lines. **Class: copy and trim.** About 320 lines survive.
- **(b) Route handlers.** The module exports an `express.Router` (line 1027), mounted at `/api` after `identify`.

  **Kept (K):**

| # | Route | Lines | Guards | Contract | Edit |
| --- | --- | --- | --- | --- | --- |
| K1 | `GET /wallets` | 75-109 | `requireApiKey` | Balances per §1.5.1, never keys | rewrite the body (below) |
| K2 | `POST /wallets/generate` `{ count = 1, label, role = 'bundle' }` | 157-172 | `requireApiKey` | `count` 1-100, role check, bundle room; logs `wallets` | add `assertRole` |
| K3 | `POST /wallets/import` `{ privateKeys: string[] \| string, label, role = 'bundle' }` | 174-191 | `requireApiKey` | Splits a string on whitespace or commas; role check; bundle room; logs `wallets` | add `assertRole` |
| K4 | the "archive is not on this API" comment | 255-271 | | | keep verbatim |
| K5 | `DELETE /wallets/:id` | 273-302 | `requireApiKey` | `ks.remove`, then one `wallets` line, plus one line per **evicted** address | none |
| K6 | `POST /wallets/export` `{ id, confirm: true }` | 304-321 | `requireApiKey, requireAuthConfigured` | `confirm === true` only; `console.warn`; logs `export` without the key | line 311, prefix |
| K7 | `POST /wallets/backup` `{ confirm: true, role?, walletIds? }` | 323-429 | `requireApiKey, requireAuthConfigured` | Per §1.5.3: the floor is `dev` + `bundle`; `walletIds` (even `[]`) wins, then `role`, then all | strip the variant (below) |
| K8 | `GET /activity?limit&kind&user` | 1002-1017 | `requireApiKey` | `viewFor(...)`, entries only | comment at 1002-1003 |
| K9 | `GET /users` | 1019-1025 | (`identify` only) | Admin only (403 otherwise); `[{id, name}]` | none (see §1.6) |

  **Dropped (D):**

| # | Route or code | Lines | Replaced by |
| --- | --- | --- | --- |
| D1 | read-only pair pricing: the section comment and `GET /wallets/pair-quote` | 111-132 | nothing (pairs) |
| D2 | `GET /wallets/pair-from-balance` | 134-155 | nothing |
| D3 | `POST /wallets/:id/role` | 193-212 | nothing. Not in spec §9; `ks.setRole` stays in the keystore. |
| D4 | `POST /wallets/claim-seasoned` | 214-253 | nothing (v4 seasoned) |
| D5 | `POST /fund` | 431-467 | `POST /transfer/fund` job (`routes/transfer.js`, new) |
| D6 | `POST /wallets/swap-to-pair` | 469-534 | nothing |
| D7 | `POST /wallets/swap-from-pair` | 536-607 | nothing |
| D8 | `/v2/relay/fund`, `/v2/relay/status`, `/v2/relay/timed-fund` (GET), `…/start`, `…/stop`, `…/resume` | 609-703 | nothing (Relay) |
| D9 | `POST /sweep` | 705-729 | `POST /transfer/sweep` job |
| D10 | selling: `publicSellPlan` 736-750, `historyTokens` 752-777, `SELLABLE_TIMEOUT_MS` 779-785, `GET /sellable` 787-840, `POST /sell/preflight` 842-853, `POST /sell` 855-908 | 731-908 | `routes/sell.js` (new). Patterns worth lifting: history first (`historyTokens`), "an empty answer beats no answer" (`withDeadline`) and strip raws before replying (`publicSellPlan`). |
| D11 | dispersers: `GET /dispersers`, `POST /dispersers/deploy`, `DELETE /dispersers/:address` | 910-1000 | nothing |

- **(c) Imports, lines 3-34:**
  - **Kept:** `express` (3), `../config` (4), `../wallets/keystore` (5), `../users/users` (17) and `../middleware/auth` (23).
  - **Trimmed:** `../store/activity` (16).
  - **[NOT COPIED]**, all deleted:

  | Line | Module |
  | --- | --- |
  | 6 | `../wallets/funding` |
  | 7-13 | `../wallets/variants` |
  | 14 | `../store/dispersers` |
  | 15 | `../store/distributors` |
  | 19 | `../evm/disperse` |
  | 20 | `../evm/deploy` |
  | 21 | `../evm/provider` |
  | 24 | `../evm/v2/holdings` |
  | 25 | `../bundle/prepareSell` |
  | 26 | `../bundle/swapToPair` |
  | 27 | `../bundle/swapFromPair` |
  | 28 | `../bundle/pairQuote` |
  | 29 | `../bundle/fireSell` |
  | 30 | `./launch` (`jsonSafe`, `withLaunchLock`; pons `routes/launch.js` is rewritten) |
  | 31 | `../relay/funding` |
  | 32 | `../relay/timedFunding` |
  | 33 | `../v4/store` |
  | 34 | `../v4/seasoned` |

  - **No longer used here:** `../store/history` (18; copied, but only `historyTokens` used it) and `ethers` `formatEther` (22).
  - **New:** `../wallets/balances` (spec §3, written new). It **must not open a connection at require time**, because three test files load this router.
- **(d) Edits, bottom-up:**
  1. **Lines 1002-1003, comment:** "funding, sweeps, deploys, wallets and exports" → "funding, sweeps, sells, launches, wallets and exports".
  2. **Delete 910-1000** (D11).
  3. **Delete 431-908** (D5-D10).
  4. **Backup (K7):**
     - 423: `` `It holds ${variant.toUpperCase()}'s wallets only — no other launcher tab's keys are in it.` `` → `"It holds this account's dev and bundle wallets only."`
     - 412-417, the note:
       - `selected` → `` `Selected export — ${wallets.length} of ${all.length} wallet(s), the rows ticked in the console. The rest are NOT in this file.` ``;
       - the role case → `` `Per-tier export — the ${wallets.length} ${role} wallet(s) only. Other wallets are NOT in this file.` ``;
       - otherwise → `'Every wallet — the dev wallet and the bundle wallets.'`.
     - 407: delete `variant,`.
     - 398-402 → `activityFor(req.user.id).record('export', \`downloaded a backup of ${wallets.length} ${scope} private key(s)\`, { count: wallets.length, scope });`
     - 392-394 → `` console.warn(`[montra-launcher] KEYSTORE BACKUP EXPORTED (${scope}) — ${wallets.length} private keys`); `` (banned at 393).
     - 381: `` `role must be one of ${[...own].join(', ')} for ${variant}` `` → `` `role must be one of ${[...own].join(', ')}` ``.
     - 363-373 (the variant default, the `BACKUP_VARIANTS` check, `rolesFor`) → `const own = new Set(['dev', 'bundle']);`
     - 323-356, the header comment and `const BACKUP_VARIANTS` → a short header: "POST /api/wallets/backup: the dev and bundle wallets' private keys, for an offline backup. Three shapes: (neither) every wallet; { role } one tier ('dev' or 'bundle'); { walletIds } exactly those rows, intersected with the floor, so a foreign id can only export fewer. Same two locks as /wallets/export."
     - 405, `chainId: config.chainId`, stays (99901).
  5. **Line 311:** `[pons-launcher] PRIVATE KEY EXPORTED` → `[montra-launcher] PRIVATE KEY EXPORTED` (banned).
  6. **Delete 193-253** (D3, D4).
  7. **Import (K3):** insert `assertRole(role);` after line 177.
  8. **Generate (K2):** insert `assertRole(role);` after line 160.
  9. **Delete 111-155** (D1, D2).
  10. **`GET /wallets` (K1):** replace 75-109 with:
      ```js
      // GET /api/wallets — addresses, roles and HYPE / quote / token balances. Never key material.
      // ?quote=0x… adds each wallet's balance of that quote and is IGNORED (not rejected)
      // unless QuoteRegistry.isEnabled(quote); ?token=0x… adds the launched token's. A
      // balance that could not be read is null, never "0".
      router.get('/wallets', requireApiKey, async (req, res, next) => {
        try {
          const ks = keystoreFor(req.user.id);
          const { quote = null, token = null } = req.query || {};
          res.json(await balances({ keystore: ks, quote, token }));
        } catch (err) {
          next(err);
        }
      });
      ```
  11. **Lines 38-73** (`MAX_BUNDLE_WALLETS = 31`, `BUNDLE_ROLES` with `v2bundle`, `NATIVE_PAIR_TOKEN`, `isNativePairToken`, `assertBundleRoom`) → replace with:
      ```js
      const WALLET_ROLES = new Set(['dev', 'bundle']);

      // keystore.add() stores an unknown role as 'bundle', which would also skip the
      // MAX_WALLETS check below, so the role is refused here before anything is written.
      function assertRole(role) {
        if (!WALLET_ROLES.has(role)) throw new Error(`role must be 'dev' or 'bundle' (got "${role}")`);
      }

      // At most MAX_WALLETS bundle wallets per user (spec §3), refused before the keystore is touched.
      function assertBundleRoom(ks, role, adding) {
        if (role !== 'bundle') return;
        const have = ks.walletsWithRole('bundle').length;
        if (have + adding > config.maxWallets) {
          throw new Error(
            `at most ${config.maxWallets} bundle wallets per user (MAX_WALLETS). You have ${have}; ` +
              `${adding} more would be ${have + adding}. Remove some first, or add up to ${config.maxWallets - have}.`
          );
        }
      }
      ```
  12. **Imports, lines 3-34** → exactly:
      ```js
      const express = require('express');
      const config = require('../config');
      const { keystoreFor } = require('../wallets/keystore');
      const { balances } = require('../wallets/balances');
      const { activityFor, viewFor } = require('../store/activity');
      const users = require('../users/users');
      const { requireApiKey, requireAuthConfigured } = require('../middleware/auth');
      ```
  - **Banned hits:** 311 and 393 are kept and renamed; 835 and 974 are deleted. `respons*` false positives at 901-902 are deleted.
  - **ETH:** every `ETH` line (42, 48, 119, 120, 136, 431, 473-566, 705, 843, 883, 951, 957) is in a replaced or deleted range.
  - **Config keys:** `chainId` (`CHAIN_ID`, default 99901) and `maxWallets` (`MAX_WALLETS`, default 25; new).
- **(e) Tests:**

| File | Lines, cases | Class | Edits | Cases deleted |
| --- | --- | --- | --- | --- |
| `src/routes/wallets.archive.test.js` | 161, 4 | copy and edit | Line 27: `'pons-archive-routes-'` → `'montra-archive-routes-'` (banned). It asserts that no route path contains `archive` (line 90), which K1-K9 satisfy. Its 101-wallet case imports through the keystore directly, so `MAX_WALLETS` does not bind. | none (4 kept) |
| `src/routes/wallets.backup.test.js` | 323, 14 | copy and trim | See the list below. | 3 deleted, 11 kept |
| `src/routes/activity.admin.test.js` | 257, 18 | copy and edit | Line 17: `'pons-activity-admin-'` → `'montra-activity-admin-'` (banned). Line 31 requires `../../server`, so the new `server.js` and **every router it mounts must load with no network I/O and no listen** (`require.main` guard, `server.js:178`). `getHealth` (78-88) needs `/api/health` registered directly on `app` (`app._router.stack`, so Express 4: keep `express ^4.21.2`), with the handler as `route.stack[0]`, answering synchronously. If the new health handler must be async, make `getHealth` `async`, `await` the `handle(...)` call, and `await getHealth(...)` in the two cases at 229-239. | none (18 kept) |
| `src/routes/wallets.test.js` | 228, 5 | **not copied** | All 5 cases test `POST /wallets/claim-seasoned` (v4), and the file requires `../v4/store`. Reuse its helpers `findRouteHandler`/`fakeRes` (30-53) in a **new** `wallets.test.js` with these cases: generate past `MAX_WALLETS` is refused before anything is written; `role: 'v2dev'` is refused by `assertRole`; a second `dev` is refused; `GET /wallets`, with `balances` stubbed, returns no `ciphertext`/`iv`/`tag`/`privateKey`. | all 5 |
| `src/routes/wallets.pairColumn.test.js` | 138, 5 | **not copied** | pairs | all 5 |
| `src/routes/wallets.quotePacing.test.js` | 80, 4 | **not copied** | Relay | all 4 |

  **`wallets.backup.test.js` edits:**
  - **Header:** lines 3-17 become "the dev/bundle-scoped key export".
  - **Add after line 33:** `process.env.USERS_PATH = path.join(tmpDir, 'users.json');`, so a developer's real `backend/data/users.json` can't leak in.
  - **`seed()`, lines 89-104:** delete 93-102 (the v2 and foreign wallets: after §2.1 they would all silently become `bundle` wallets and break the counts), and return `{ ks, dev, bundle }`.
  - **Remove the `variant: 'v1'` body field** at lines 135, 190, 210, 228, 237, 261, 282, 299 and 317.
  - **Line 131:** rename the case to "exports the dev wallet and the bundle wallets, nothing else"; delete 140 (`variant`) and 143-146; keep 138-139, 141 and 149.
  - **Line 220:** rename the case to "refuses a role that is not dev or bundle"; keep the `'v2bundle'` and `'v4seed'` probes (both are refused by `own.has`); reword the comments at 224-225 and 234.
  - **Line 273:** rename the case to "walletIds can never reach another user's wallets". Line 275 → `const { bundle } = seed(userId); const other = seed(\`${userId}-other\`);`; line 283 → `walletIds: [bundle[0].id, other.bundle[0].id, other.dev.id]`; 289-290 are unchanged.
  - **Line 306:** line 310 body → `{ confirm: true }`; 312 → `/Every wallet/`; 313 → `/dev and bundle wallets only/`; 322 (`/1 of 4/`) is unchanged.
  - **Delete these cases:**
    - "exports V2's own wallets only — never v1's" (152-167);
    - "with no variant is v1, not the whole keystore" (169-182);
    - "refuses a variant that is not v1 or v2" (243-253).
- **(f) Writes:** through the keystore (live and archive files) and the activity log. Private keys appear only in the HTTP answers of K6/K7 and are never logged.

### 2.10 `backend/src/evm/errors.js` → `backend/src/montra/errors.js`

- **(a)** 42 lines. **Class: copy as is, then extend.** It is fully chain-agnostic and has no imports.
- **(b) Export:** `rpcMessage(err) => string`, the most specific message from an ethers or JSON-RPC error:
  - ethers' `shortMessage`, unless that is vague ("could not coalesce", "unknown error");
  - otherwise `info.error.message`, `error.message` or `err.message`, with `(code N)` appended when vague;
  - capped at 300 characters; `'unknown error'` for a falsy input.
- **(c)** No imports.
- **(d)** Copy verbatim as the first export of `montra/errors.js`. Spec §3 puts operator messages there, and `server.js`'s error handler imports it (§2.12).
  - **The gap to fill with new code** (spec §7 and §11): `rpcMessage` reads `info.error.message` and `.code` but **drops `info.error.data`**, which is where Montra puts `montra` (the refusal code), `retryAfter` (seconds), `next` and `need` (docs 2216-2240).
  - Add `montraRefusal(err) => { code, retryAfter, next, need, message } | null`, and a revert-selector decode from `docs/montra/abis.json`.
  - Make the operator text "one plain sentence plus the raw code".
- **(e) Test:** `src/evm/errors.test.js`, 40 lines, 4 cases → `backend/src/montra/errors.test.js`, **copy as is**: lines 8, 20, 29 and 36. Its `-32005` fixture is Montra's own refusal code. Add cases for `montraRefusal`.
- **(f)** Writes nothing.

### 2.11 `backend/src/evm/receipt.js` → rewrite as `backend/src/send/receipts.js`

- **(a)** 51 lines. **Class: rewrite** (not copied).
- **(b) Export today:** `waitForReceipt(rpc, hash, { pollMs = config.receiptPollMs, timeoutMs = config.receiptTimeoutMs } = {}) => Promise<receipt | null>`. It polls one hash and returns `null` on timeout.
- **(c) Imports:** `../config` (`receiptPollMs` = 50, `receiptTimeoutMs` = 120000).
- **(d) Why it is rewritten, not copied:**
  - At its 50 ms default it is 20 reads a second per pending send. The Montra read budget is 6,000 weight a minute (docs 2190), and spec §7 asks for batches of at most 50 calls every 750 ms.
  - The header (lines 3-14) describes a 100 ms chain and the pons v1/v2 race.
  
  **Patterns to keep in the new module:** the provider guard at 27-32 (throw at once if `getTransactionReceipt` is missing), "a blip mid-poll is not a failure" at 38-48, and "null on timeout, not a hang".
- **(e) Test:** `src/evm/receipt.test.js`, 43 lines, 3 cases. **Not copied;** rewrite it as `send/receipts.test.js` with the same three intents:
  - "returns the receipt as soon as it appears" (line 8);
  - "a blip mid-poll does not abort the wait" (24);
  - "gives up with null rather than hanging forever" (37).
- **(f)** Writes nothing.

### 2.12 `backend/server.js`

- **(a)** 185 lines. **Class: copy and trim.**
- **(b)** Exports the Express `app` (line 185). It listens only when run directly (`require.main === module`, 178).
- **(c) Imports:**
  - **Kept:** `fs`, `path`, `express` (3-5), `./src/config` (7), `./src/users/users` (9), `./src/middleware/auth` (10) and `./src/routes/wallets` (11).
  - **Rewritten:** `./src/routes/launch` (12; the new module).
  - **[NOT COPIED]:** `./src/evm/factory` (8), `routes/distributor` (16), `v3` (20), `v4` (21), `v5` (22), `v6` (23), `v7` (27), `v8` (31), `holderFees` (36), `tp` (40), `tp/hostGate` (41) and `v4/runner` (42).
  - **Moved:** `./src/evm/errors` (43) → `./src/montra/errors`.
  - **New:** `./src/routes/montra`, `./src/routes/transfer`, `./src/routes/sell` and `./src/routes/health` (a synchronous `snapshot()` of the cached registry and RPC state).
- **(d) Keep / drop, by line range:**

| Lines | What | Verdict |
| --- | --- | --- |
| 1-7, 9-12 | requires | keep; replace 12 with the new launch router and add the four new requires |
| 8 | `factory` | delete |
| 13-42 | out-of-scope routers, tp, hostGate, v4Runner (banned: rhbond at 37) | delete |
| 43 | `rpcMessage` | `require('./src/montra/errors')` |
| 45-46 | `const app = express();` | keep |
| 47 | `express.json({ limit: '1mb' })` | → `'4mb'` (§1.5.7) |
| 49-53 | `dist` = `../frontend/dist`, `hasBuild` | keep |
| 54-57 | `dappHostGate` (banned: rhbond at 57) | delete |
| 58 | `express.static(dist)` | keep |
| 60-84 | `GET /api/health` | keep on `app`, synchronous. Keep 61-67 (caller resolution), 70-71, 73-82 and the `admin` field. 69: `name: 'montra-launcher'` (banned). 72: `factory: config.factoryAddress` → `registry: config.montraRegistry`. Add `maxWallets: config.maxWallets`, `defaultSlippageBps: config.defaultSlippageBps` and `...health.snapshot()` (`addresses`, `rpc: { sendsEnabled, reason, breaker, checkedAt }`), per §1.5.2. |
| 86-88 | `/api/tp` | delete |
| 89-91 | `identify`, wallet routes, launch routes | keep; add `app.use('/api', montraRoutes); app.use('/api', transferRoutes); app.use('/api', sellRoutes);` |
| 92-99 | other routers | delete |
| 101-107 | the 404 / SPA fallback (`/api/*` → JSON 404, else `index.html`, else "no frontend build") | keep |
| 109-113 | the error handler (400 + `rpcMessage`) | keep; line 111 → `[montra-launcher] request error:` (banned) |
| 115-118 | `server`, `main()`, `assertLiveReady()` when live | keep |
| 120-132 | `factory.validate()` | replace with the spec §10 boot checks: `eth_chainId` must equal `config.chainId` (99901), and the registry at `config.montraRegistry` must answer. Keep the pattern of 128-131: in `DRY_RUN`, log and continue; live, throw. Banned hits at 125, 129 and 131 go with it. |
| (new, after the checks) | reconcile unfinished jobs on boot (spec §8) | add: `await jobs.reconcileAll()`, which never resumes on its own |
| 134-151 | v4 resume | delete |
| 153-160 | v6 allowlist warm-up | delete |
| 162-167 | `app.listen(config.port, config.host, …)` | keep; prefixes at 163-166 → `[montra-launcher]` (banned) |
| 170-176 | `shutdown`, SIGINT/SIGTERM | keep; 171 prefix (banned) |
| 178-185 | `require.main` guard, `module.exports = app` | keep; 180 prefix (banned) |

  - **ETH:** both `ETH` lines (28-29) are in the deleted 13-42.
  - **Config keys after the trim:** `dryRun`, `chainId`, `explorerUrl`, `apiKey`, `port`, `host`, `assertLiveReady()`, `montraRegistry`, `maxWallets` and `defaultSlippageBps`.
- **(e) Tests:** `activity.admin.test.js` requires this file (§2.9(e)). It has no test of its own. Spec §12's DRY_RUN guard test belongs to `send/dryrun.js`.
- **(f) Writes:** nothing. It serves `frontend/dist` (gitignored) statically.

### 2.13 `backend/src/config.js`: the keys the copied modules need

`config.js` (451 lines) is **rewritten** for spec §10, not copied. These parts can be **lifted** verbatim:

- 1-26: `dotenv`, `bool`, `num`, `lowerOrNull`, `DRY_RUN`, `port`, `host`;
- 177-180: `keystorePassphrase`, `keystorePath`, `historyPath`;
- 189: `archiveMax`;
- 192: `usersPath`;
- 194: `apiKey`;
- 207-210: `adminUsers`;
- 435-451: `assertLiveReady` and the exports.

Trim the comment at 182-188, which cites V4 and tabs.

**Every property a copied module reads:**

| Property | Env | Default | Read by |
| --- | --- | --- | --- |
| `dryRun` | `DRY_RUN` | `true` | `server.js` |
| `port` | `PORT` | `3100` | `server.js` |
| `host` | `HOST` | `'127.0.0.1'` | `server.js` |
| `chainId` | `CHAIN_ID` | **`99901`** (was 4663) | `server.js` health, `routes/wallets.js` backup |
| `explorerUrl` | `EXPLORER_URL` | **`''`** (was Robinhood's blockscout) | `server.js` health → frontend links |
| `montraRegistry` | `MONTRA_REGISTRY` | `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` | `server.js` health and boot (new) |
| `maxWallets` | `MAX_WALLETS` | `25` | `routes/wallets.js` (new) |
| `defaultSlippageBps` | `DEFAULT_SLIPPAGE_BPS` | `100` | `server.js` health (new) |
| `keystorePassphrase` | `KEYSTORE_PASSPHRASE` | `null` | `keystore.js`, `scripts/archive.js`, `assertLiveReady` |
| `keystorePath` | `KEYSTORE_PATH` | `path.join(__dirname, '..', 'data', 'wallets.keystore.json')` | `keystore.js` (and the archive's directory) |
| `historyPath` | `HISTORY_PATH` | `path.join(__dirname, '..', 'data', 'launches.json')` | `history.js`, `activity.js` (directory), `keystore.adoptLegacy` |
| `archiveMax` | `ARCHIVE_MAX` | `100` | `keystore.js` |
| `usersPath` | `USERS_PATH` | `path.join(__dirname, '..', 'data', 'users.json')` | `users.js` |
| `apiKey` | `API_KEY` | `null` | `auth.js`, `server.js`, `assertLiveReady` |
| `adminUsers` | `ADMIN_USERS` | `[]` (a mutable array, lowercased) | `users.isAdmin` |
| `assertLiveReady()` | | | `server.js` (lines 439-448 verbatim: refuses live without the passphrase, and without `API_KEY` unless users exist) |

`receiptPollMs` and `receiptTimeoutMs` are not needed, because `receipt.js` is not copied. The send-path keys (`SEND_RPC_URL`, `READ_RPC_URL`, `MONTRA_API_URL`, `FIRST_BUY_MAX_SUPPLY_PCT`, `SEND_PER_MIN`, `SEND_GAP_MS`) belong to the new modules (spec §10).

### 2.14 `backend/package.json`

- **(a)** 42 lines. **Class: copy and edit.**
- **(d)** Banned hits:
  - line 2, `"name": "pons-launcher"`;
  - line 5, the description (pons, ponsfamily.com, Robinhood Chain).

  Drop these:

  | Line(s) | What | Why |
  | --- | --- | --- |
  | 18-30 | scripts `v2:watch`, `v2:simulate`, `v4:simulate`, `latency`, `burst`, `pairs`, `tick-race`, `deploy`, `rescue`, `tp:smoke`, `tp:account-browser`, `inclusion`, `wallets` | none of those scripts is copied (`scripts/wallets.js` is a B-class port the spec does not list) |
  | 37 | `@noble/curves` | the tp browser script only |
  | 40 | `solc` | `evm/deploy.js` only |
  | 11 | the `scripts/lib/*` test globs | `scripts/lib` is the tp dApp's |

  The new file:

```json
{
  "name": "montra-launcher-backend",
  "version": "0.1.0",
  "private": true,
  "description": "Launch a token on Montra (Elysium, gas in HYPE) with the creator's first buy, then paced wallet buys, funding, selling and the sweep.",
  "type": "commonjs",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js",
    "test": "node --test \"src/**/*.test.js\" \"../shared/*.test.js\"",
    "user:add": "node scripts/user.js add",
    "user:list": "node scripts/user.js list",
    "user:remove": "node scripts/user.js remove",
    "archive:list": "node scripts/archive.js list",
    "archive:restore": "node scripts/archive.js restore",
    "archive:purge": "node scripts/archive.js purge",
    "check:live": "node scripts/check-live.js"
  },
  "engines": {
    "node": ">=20"
  },
  "dependencies": {
    "dotenv": "^16.4.7",
    "ethers": "^6.13.5",
    "express": "^4.21.2"
  }
}
```

`check:live` is spec §12's new read-only script; it is not copied. pons's lockfile resolved `ethers` to **6.17.0**, which is what the port map's ethers observations (fee population, batching, retries) were measured against. Pin `"ethers": "6.17.0"` if those observations must hold. Keep Express on 4.x (§2.9(e)).

## 3. Frontend: shell, build and shared pieces

Source root `D:\projects\pons-launcher\frontend` at commit `661bf99`, destination `D:\projects\montra-launcher\frontend`, same relative paths unless stated. Every line number is pons-launcher's. Delete ranges bottom-up so earlier numbers stay valid. "Banned hits" are the matches of `(^|[^a-z])pons|robinhood|rhbond|4663|weth` (case-insensitive); the `respons*` false positives a bare `pons` grep would add are counted separately.

**Banned-string summary for this part.** Real hits are in 13 files and are listed per file below. A bare case-insensitive `pons` grep adds 5 false-positive lines in kept files: `api.js` 60, 86 and 113 ("response"), `styles.css` 3190 ("responsive") and `ResultPanel.jsx` 158 ("response", twice). There are no `4663` or `WETH` hits anywhere in this part. "ETH" as the gas token appears in UI text in `Guide.jsx`, `HistoryPanel.jsx` and `ResultPanel.jsx`, and in comments only in `Address.jsx`, `styles.css` and `App.jsx`.

**Contracts with other parts of the manifest** (all fixed in §1.5):

- **`GET /api/health`:** the shell reads `dryRun`, `chainId`, `explorer`, `multiUser`, `user`, `apiKeyRequired` and `admin`, and the banner reads `rpc.sendsEnabled`, `rpc.reason` and `rpc.breaker` (§1.5.2).
- **Logo:** it is not uploaded when it is picked (see LogoField). Montra clears an upload that no launch names "after about an hour" (docs 794), and spec §4.4 uploads at preflight. So the image rides in the `POST /api/launch/preflight` body as a data URL. `express.json` takes `4mb` and nginx `client_max_body_size 4m` (§1.5.7, §2.12, §5.5): a 2 MB image is about 2.7 MB in base64, plus the JSON.
- **Backup:** `POST /api/wallets/backup` takes `{ confirm: true, role?, walletIds? }` with no `variant` (§1.5.3, §2.9 K7).
- **Activity:** the filter list equals the kinds in §1.5.5.
- **Users:** `GET /api/users` (admin only) is kept in `routes/wallets.js` (§2.9 K9) and listed in §1.6 as an addition to spec §9.

---

### src/main.jsx

- **(a)** `frontend/src/main.jsx`, 34 lines. **Class: copy and edit.**
- **(b)** No exports. Side effects: imports the fonts and CSS, applies the saved theme to `<html data-theme>` before the first paint, and mounts `<App/>` in `StrictMode` on `#root`.
- **(c)** Imports: `react`, `react-dom/client`, `@fontsource/inter/latin-{400,500,600,700}.css`, `@fontsource/jetbrains-mono/latin-{400,500,600,700}.css`, `./App.jsx`, `./styles.css` and `./shell.css`. All are copied; App.jsx is rewritten.
- **(d)** Edits: line 24, `'pons-launcher.theme'` → `'montra-launcher.theme'`. That is the only banned hit.
- **(e)** No tests.
- **(f)** Reads `localStorage['montra-launcher.theme']`.

### src/ThemeToggle.jsx

- **(a)** 51 lines. **Class: copy and edit.**
- **(b)** `export default function ThemeToggle()`: a button that flips `document.documentElement.dataset.theme` between light and dark (dark means the attribute is absent), persists the choice and renders a sun or moon icon with a label. No props, no API calls.
- **(c)** Imports: `react`, `react-icons/lu` (`LuSun`, `LuMoon`).
- **(d)** Edits: line 17, `const KEY = 'pons-launcher.theme'` → `'montra-launcher.theme'`. It must stay identical to main.jsx line 24.
- **(e)** No tests.
- **(f)** Writes `localStorage['montra-launcher.theme']` = `'light' | 'dark'`.

### src/format.js

- **(a)** 26 lines. **Class: copy as is.**
- **(b)** `export function shortAddress(a, lead = 8, tail = 6)`: display-only shortening (`0x1234…abcdef`). It returns `''` for a falsy input, and the input unchanged when it is already short.
- **(c)** No imports.
- **(d)** No edits; no banned hits.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/api.js

- **(a)** 178 lines. **Class: copy and trim.**
- **(b)** Exports:

| Export | Signature | Contract |
| --- | --- | --- |
| `getApiKey` | `() => string` | The key this tab is using (module scope, seeded from sessionStorage). |
| `setApiKey` | `(key) => void` | Sets the key, mirrors it to sessionStorage, and removes it when empty. Storage errors are swallowed. |
| `notify` | `(message, kind = 'info') => void` | Dispatches the window event `montra:notice` with `{ message, kind }`, where `kind` is `'error' \| 'ok' \| 'info'`. |
| `api` | `async (path, method = 'GET', body, { quiet = false } = {}) => json` | `fetch('/api'+path)` with the `x-api-key` header and a JSON body. On a non-2xx answer it throws an `Error(json.error)` carrying `.status`. Non-GET failures toast, unless `quiet`. |
| `downloadBackup` | `async ({ role = null, walletIds = null, format = 'json' } = {}) => string` (after the trim) | Posts `/wallets/backup`, builds JSON, CSV or XLSX in a Blob, downloads it under `backupFileName(...)` and returns a one-line report. |
| `uploadLogo` | `async (file) => { uri, gatewayUrl }` | **Deleted** (see the edits). |

- **(c)** Imports: `./components/backupScope.js` (`backupFileName`, copied and trimmed) and `./components/xlsx.js` (`buildXlsx`, `XLSX_MIME`, copied).
- **(d)** Edits, bottom-up:
  1. Lines 165-178: delete `uploadLogo` and its comment. No logo route exists in spec §9, and the image rides in the preflight body (see LogoField). Line 167, "the pons worker", goes with it.
  2. Line 162: `` `${data.count} ${variant.toUpperCase()} key(s) written to ${name} — store it offline` `` → `` `${data.count} key(s) written to ${name} — store it offline` ``.
  3. Line 149: delete `    variant,` (the `backupFileName` argument).
  4. Line 124: `const payload = { confirm: true, variant };` → `const payload = { confirm: true };`.
  5. Line 118: delete `  variant = 'v1',`.
  6. Lines 94-116 (doc comment): drop "ONE v1/v2 tab's", "V3 through V8", the `variant` bullet (103) and "(offered on V2 only)" (109). XLSX is offered for every backup now (see BackupControls).
  7. Lines 58-67 (doc comment on `quiet`): replace the v2-funding/504 story with one neutral sentence ("suppresses the automatic error toast for this call; the caller then owns the notice"). The code stays.
  8. Line 54: `'pons:notice'` → `'montra:notice'`.
  9. Line 17: `'pons-launcher.apiKey'` → `'montra-launcher.apiKey'`.
  10. Lines 15-16: `deploy/nginx-rhbond.conf` → `deploy/nginx.conf`.
- **Banned hits:** 15 (rhbond), 17, 54 and 167 (pons). False positives: 60, 86 and 113.
- **(e)** No tests.
- **(f)** Writes `sessionStorage['montra-launcher.apiKey']` and a browser download named `{n}pcs-MONTRA-{what}-{YYYY-MM-DD}.{json|csv|xlsx}` (see backupScope).

### src/App.jsx

- **(a)** 1,383 lines. **Class: rewrite.** Keep the shell skeleton by line range; the whole panel stack moves into `src/pages/TransferPage.jsx` and `src/pages/LaunchPage.jsx` (spec §3).
- **(b)** Export: `export default function App()`. It renders the frame (Toaster, sidebar, top bar, content, status bar) and the active page, owns `health`, `wallets`, `rows`, the API key and `output`/`report`, and passes them down.
- **(c)** Imports today, lines 1-69. Keep: `react` (line 1; drop `useMemo`/`useRef` if unused), `framer-motion` `LazyMotion, MotionConfig, domMax` (2), `react-icons/lu`, reduced to `LuRocket, LuArrowRightLeft` (3), `./ThemeToggle.jsx` (4), `./api.js` `api, getApiKey, setApiKey` (5), `./format.js` (6) and `./components/Toaster.jsx` (52). Not copied:
  - `../../shared/bundleShare.js` (11);
  - `./variant.js` (12);
  - `./pairAssets.js` (13);
  - `./components/pairCurve.js` (16);
  - `./components/quoteAsset.js` (21-30; becomes `./components/stepPlan.js` (§4), from which App imports `stepOrder`, `stepNeed` and the lifted `resolveSteps`);
  - `QuotePanel` (33), `PairSwapPanel` (42), `DispersersPanel` (43), `HolderFeesPanel` (47), `BundlerV2Panel` (50) and `ExternalFundPanel` (51);
  - `V3Console`…`V8Console` (56-69).
  
  These move to the pages: Modal/Fact (31), Guide (32), Sequence (34), DevWalletPanel (35), WalletsPanel (36), FundPanel (37), LaunchForm (44), ResultPanel (45), SellPanel (46), HistoryPanel (48) and ActivityPanel (49). New imports: `./pages/TransferPage.jsx` and `./pages/LaunchPage.jsx`.

**(d) Keep / drop, by line range:**

| Lines | What | Verdict |
| --- | --- | --- |
| 1-6 | react, framer, icons, ThemeToggle, api, format | keep (icons reduced to `LuRocket, LuArrowRightLeft`) |
| 7-30 | bundleShare, variant, pairAssets, pairCurve, quoteAsset | drop |
| 31-51 | panel imports | move to the pages; drop QuotePanel, PairSwap, Dispersers, HolderFees, BundlerV2, ExternalFund |
| 52 | Toaster | keep |
| 53-71 | V3-V8 imports, `bundleShareModule` destructure | drop |
| 73-80 | `short`, `plural`, `andList` | move to the pages (used by their step details) |
| 82-95 | `TAB_TITLE` | replace with `const PAGE_TITLE = { transfer: 'Transfer', launch: 'Launch' };` |
| 97-103 | `DRAFT_FIELDS` | move to LaunchPage (the launch step's "still needs") |
| 105-117 | `const animation = domMax` and its comment | keep |
| 119 | `export default function App()` | keep |
| 120-124 | `SHOW_V2_BUNDLER`, `mode` | drop |
| 125-131 | `tab` state | replace with `const [page, setPage] = useState('transfer');` |
| 132-135 | `roles = rolesFor(tab)` | drop (roles are the literals `'dev'` and `'bundle'`) |
| 136 | `health` | keep |
| 137 | `wallets` | keep (both pages read it) |
| 138 | `configs` (`/configs`, the pons factory) | drop; LaunchPage reads `GET /montra/menu` itself |
| 139 | `history` | move to LaunchPage |
| 140 | `output` | keep |
| 141-144 | `key` from `getApiKey` | keep |
| 145-150 | `draft` | move to LaunchPage |
| 151-153 | `rows` | keep in App, passed to both pages. WalletsPanel (Transfer page) edits both Fund and Buy; LaunchForm (Launch page) reads Buy. Kept in App, it survives a page switch (§1.5.9). |
| 154-158 | `sizing` | drop |
| 159-189 | `pairToken`, `configV2`, `pendingPair`, `stranded`, `dispersers`, `sellable` | drop; `sellable` comes back inside LaunchPage via SellPanel's `onState` |
| 191 | `setRow` | keep |
| 193-317 | quote resolution, the tab-reset effect, the `sized`/`share` memo | drop |
| 319-332 | `reportedAt`, `report()` | keep |
| 334-351 | `loadWallets` with the pair ref | keep and simplify to `const loadWallets = useCallback(async () => setWallets(await api('/wallets')), []);` (delete 334-347) |
| 352-358 | `loadHistory` with `&variant=${tab}` | move to LaunchPage as `api('/launches?limit=15')` |
| 360-370 | `loadAll` | keep; delete line 364 (`/configs`) and line 365 (`loadHistory`); line 366 becomes `setOutput('Ready.')` |
| 372-378 | debounced reload on a key change | keep |
| 380 | `live` | keep |
| 381 | `funded` | move to TransferPage, with `w.role === 'bundle'` and a HYPE balance field (`balanceHype`, §1.5.1) |
| 383-391 | `credential` | keep. In the comment on line 385, `deploy/nginx-rhbond.conf` → `deploy/nginx.conf`. |
| 393-474 | pair re-read, `/v2/configs`, the quote-change machinery | drop |
| 476-478 | `needsKey` | keep |
| 480-752 | `steps` memo | moves to each page, rewritten. The plan entries (529-644) are pons-specific and are rewritten. The renumbering (661-664) and the state machine (702-748: `waitsOn`, `blocked`, the single `now`, `chip`, `wait`) are generic: extract them into a pure `export function resolveSteps(plan)` in `frontend/src/components/stepPlan.js` (the trimmed `quoteAsset.js` of §4; one module, §1.5.8) that both pages call, and give it a test. |
| 754-760 | `step(key)`, `nums` | move to the pages |
| 762-775 | `LazyMotion features={animation} strict`, `MotionConfig reducedMotion="user"`, `<Toaster/>`, `.app-shell` + `is-live` | keep |
| 771-774 | comment naming "SOLARBA-chrome" | reword (neutral) |
| 776-787 | `<aside className="side">`, `.side-brand` | keep; line 783 glyph `p` → `m`; line 785 `pons<b>·</b>launcher` → `montra<b>·</b>launcher` |
| 788-797 | `.side-nav`, `.side-label`, the first `.side-item` | keep as the pattern; line 789 `Consoles` → `Pages` |
| 798-858 | v2-v8 nav buttons (v7 commented out at 838-850) | drop |
| 859-863 | `</nav>`, `.side-foot` + `<ThemeToggle/>`, `</aside>` | keep |
| 865-943 | top bar: title + subtitle, chain chip, signed-in chip, `mode-chip`, API-key field + "forget", the not-signed-in hint | keep; line 870 `TAB_TITLE[tab]` → `PAGE_TITLE[page]`; lines 871-885, the subtitle ternary, become `{page === 'transfer' ? 'dev wallet, bundle wallets, funding and the sweep' : 'launch with the first buy, wallet buys, selling'}` |
| 945-951 | `.content` > `<main>` | keep |
| 953-1005 | V3-V8 branches and `) : ( <>` | drop |
| 1007-1061 | hidden V2 bundler | drop |
| 1063-1081 | `.sequence` wrapper, `<Sequence steps notice/>`, `<Guide steps/>` | move into each page. Line 1070 becomes `<div className="sequence">` (no `hidden`). Keep the `notice` expression of 1073-1079 verbatim: it is the "connecting / paste the key" pattern. |
| 1083-1177 | QuotePanel and the quote-change Modal | drop |
| 1179-1312 | DevWallet, Dispersers, Wallets, Fund, ExternalFund, PairSwap, LaunchForm, ResultPanel, SellPanel | move to the pages (props per §4). Dispersers (1187-1196), ExternalFund (1225-1227) and PairSwap (1239-1251) are dropped. |
| 1314-1325 | HolderFeesPanel | drop (later phase) |
| 1327-1329 | `</div>`, `</>`, `)}` closing the dropped branches | drop |
| 1331-1349 | `.divider` "records", HistoryPanel, ActivityPanel | move to LaunchPage (spec §1: "history and activity" are on the Launch page) |
| 1350-1351 | `</main>`, `</div>` | keep |
| 1353-1378 | `.statusbar`: chain, user, dry/live | keep |
| 1379-1383 | closing tags | keep |

**Banned hits.** These all fall in dropped or reworded lines:

- line 196 (pons v1), in the dropped range 193-317;
- line 385 (rhbond), a comment, reworded;
- line 785 (`pons·launcher`), renamed;
- lines 1008, 1017 and 1259 (pons), dropped;
- line 1317 (pons v2), dropped.

The ETH text is all in dropped ranges: 515-615, 879 and 883.

**New sidebar,** mapped onto lines 788-797 (same classes, same `is-on` pattern):

```jsx
<nav className="side-nav">
  <div className="side-label">Pages</div>
  <button type="button" className={page === 'transfer' ? 'side-item is-on' : 'side-item'} onClick={() => setPage('transfer')}>
    <LuArrowRightLeft size={16} aria-hidden="true" />
    Transfer
  </button>
  <button type="button" className={page === 'launch' ? 'side-item is-on' : 'side-item'} onClick={() => setPage('launch')}>
    <LuRocket size={16} aria-hidden="true" />
    Launch
  </button>
</nav>
```

**Content area,** replacing 953-1349 inside `<main>`:

```jsx
{rpcDown && (
  <div className="notice danger">
    <h3>Montra RPC is not taking sends</h3>
    <ul><li>{health.rpc.reason || 'sends disabled'} — reported by rpc.montramarkets.xyz, not by this console.</li></ul>
  </div>
)}
<div hidden={page !== 'transfer'}><TransferPage {...common} /></div>
<div hidden={page !== 'launch'}><LaunchPage {...common} /></div>
```

Here `common = { health, credential, wallets, rows, setRow, live, reload: loadWallets, report, output, reportedAt }` and `rpcDown = health?.rpc && (health.rpc.sendsEnabled === false || health.rpc.reason)`. The two pages stay mounted and only `hidden` toggles, so the form state and a running job's poll survive a page switch.

The health banner reuses the existing `.notice` / `.notice.warn` / `.notice.danger` classes (`styles.css` 1424 and 2767). Re-read `/health` every 30 s, in an effect beside lines 372-378, so the banner follows Montra's state. Today health is read only on a key change.

- **(e)** No tests (no `.jsx` has a test). Add cases to `src/components/stepPlan.test.js` (§4) for the extracted `resolveSteps`: it covers exactly one `now`, `done` outranking a block, and the `wait` text.
- **(f)** No direct storage. It writes through `setApiKey`, which writes sessionStorage.

### src/variant.js and src/variant.test.js

- **(a)** `variant.js` 48 lines; `variant.test.js` 86 lines, 6 cases. **Class: not copied.**
- **(b)** Exports `VARIANTS`, `DEFAULT_VARIANT`, `rolesFor(variant)`, `isBundle(wallet, variant)` and `isDev(wallet, variant)`.
- **(c)** None.
- **(d)** Every consumer is trimmed instead: App.jsx line 12, backupScope.js line 1, and §4's DevWalletPanel, FundPanel, LaunchForm and WalletsPanel. `rolesFor(x).dev` becomes `'dev'` and `rolesFor(x).bundle` becomes `'bundle'`.
- **(e)** All 6 cases are dropped with the file, because they test the v1/v2/v5 role tables and their drift against the backend `variants.js`:
  - "the v1 table shows no v2 wallet" (line 29);
  - "the v2 table shows no v1 wallet" (35);
  - "the two tables never share a row" (41);
  - "isDev and isBundle answer for the right launcher only" (50);
  - "the console falls back to v1 on an unknown variant instead of blanking" (59);
  - "the console role map matches the backend one exactly" (68).
- **(f)** Writes nothing.

### src/styles.css

- **(a)** 3,633 lines. **Class: copy whole, then make the edits below; prune later.**
- **(b)** No exports. It is the design system: the tokens and light theme (466), the money-law button ladder (1008-1250), the notice rail (1424), tags (1571), the sequence and step spine (1660-2138), the guide (2139), tables (2178-2464), the address cell (2465), icon controls (2538), notices (2767), the guarded launch control (2890), result stats (2972), the discrete meter (3051), history (3107), the logo field (3123), responsive rules (3190), the activity log (3381) and the dialogs (3429).
- **(c)** No imports.
- **(d)** Required edits:
  - Line 2, `* pons-launcher console — CELL & CARET.` → `* montra-launcher console — CELL & CARET.`
  - Line 1816, `layoutId="pons-here"` → `layoutId="montra-here"` (a comment, matching Sequence.jsx).
  - Optionally, "ETH" in comments → "HYPE" at 1034, 1293, 1406, 2458 and 2472. There is no ETH in any rule or `content:` string.
  - False positive: 3190 ("responsive").
- **Optional cuts,** each used only by dropped components and verified by grepping `className` across `src/`:
  - 2231-2257, `.seed-group-head` (v4 `V4SeedPanel` only);
  - 3299-3306, `.disperser-list` (Dispersers, BundlerV2 and HolderFees only).
- **Do NOT cut:**
  - `.disperse-panel` (3271-3298): ActivityPanel's `<details className="disperse-panel">` uses it.
  - `.pair-fund*` (1381-1422): WalletsPanel lines 1360 and 1860 use it for the fill and top-up boxes.
  - `.distribute*` (1255-1289): today only v5 uses it, but it is the auto-fill box style.
  - `.protocol` (3308-3346): today only LaunchForm's pons protocol switch uses it, but it is the natural segmented control for the new quote / tier / window picker. Cut it only if §4's LaunchForm does not use it.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/shell.css

- **(a)** 752 lines. **Class: copy as is.**
- **(b)** No exports. Frame styles: sidebar (84), title rule (258), tags (318), the dry/live readout (382), working area (410), status line (424), live frame (510), indigo neutral primary (550), theme toggle (600), narrow screens (643) and reduced motion (739).
- **(c)** No imports.
- **(d)** No edits. There are no banned hits and no `respons*` lines, and no selector belongs to a dropped console: grepping for `v[3-8]|dapp|relay|seed|pair|tab` matched no selectors. Every class App's kept skeleton uses is defined here or in styles.css: `side`, `side-brand`, `glyph`, `word`, `side-nav`, `side-label`, `side-item`, `is-on`, `side-foot`, `topbar`, `topbar-title`, `sub`, `chip`, `chip-dot`, `k`, `v`, `mode-chip`, `content`, `statusbar`, `app-shell` and `is-live`.
- **(e)** No tests.
- **(f)** Writes nothing.

### vite.config.js (and vite.dapp.config.js)

- **(a)** `frontend/vite.config.js`, 77 lines. **Class: copy and trim.** `frontend/vite.dapp.config.js` (8 lines), `frontend/dapp/index.html` and `frontend/scripts/dapp-size.mjs` are **not copied** (the dApp is a later phase).
- **(b)** Today's exports: `CONSOLE_ENTRY`, `DAPP_ENTRY`, `pageConfig(input, { emptyOutDir, assetsDir })` and `default`. After the trim there is only `default` (a plain `defineConfig`).
- **(c)** Imports: `vite`, `@vitejs/plugin-react`, `node:url`.
- **(d)** Edits, bottom-up:
  1. Lines 74-77: replace with the default export below. In the comment, drop "(the dApp at /dapp/)".
  2. Lines 33-72: delete `CONSOLE_ENTRY`, `DAPP_ENTRY` and `pageConfig`, together with the dApp/host-gate comment (36-50).
  3. Line 22: `name: 'pons-shared-commonjs'` → `name: 'shared-commonjs'`.
  4. Lines 5-8: reword the comment to "shared/ holds pure code both the backend and the console run (inputLimits, feeRoute, units, supplyShare)…". Drop "bundle-share arithmetic" and "caps".
  
  Lines 1-4, 9-21 and 23-31 are kept verbatim.
- **Banned hit:** 22.

The resulting file:

```js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// shared/ holds the pure code both halves run: input limits, the fee-route check,
// units and the supply share. It is CommonJS because the backend requires it
// directly, and the console imports the same file, so what the operator sees while
// typing and what the server checks cannot come from two implementations.
const SHARED = fileURLToPath(new URL('../shared/', import.meta.url)).replace(/\\/g, '/');

/* lines 11-19 verbatim */
function sharedCommonJs() {
  return {
    name: 'shared-commonjs',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').startsWith(SHARED)) return null;
      return {
        code: `const module = { exports: {} };\nconst exports = module.exports;\n${code}\nexport default module.exports;`,
        map: null,
      };
    },
  };
}

// In dev the console runs on :5173 and the API on :3100, so /api is proxied. In
// production `npm run build` emits dist/ and the backend serves it: one origin.
export default defineConfig({
  plugins: [sharedCommonJs(), react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.API_TARGET || 'http://127.0.0.1:3100', changeOrigin: true } },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
```

**The `shared/` convention this plugin enforces:**

- In dev, Vite serves source untouched. The plugin wraps every file under `../shared/` as `const module = { exports: {} }; const exports = module.exports; <file>; export default module.exports;`.
- `require` is therefore undefined in the browser, so a shared file **may not `require` or `import` anything**. It may only assign `module.exports` or `exports.x`.
- The console imports it with a **default import** and destructures: `import share from '../../shared/x.js'; const { fn } = share;`. Named ESM imports do not work in dev.
- In production, Rolldown converts the CommonJS itself and the default import is again `module.exports`.
- The match is on the resolved path prefix, so only `shared/` is wrapped. `shared/*.test.js` files are never imported by the console.

- **(e)** No tests.
- **(f)** The build writes `frontend/dist/` (gitignored by `dist/` in the root `.gitignore`).

### index.html

- **(a)** `frontend/index.html`, 16 lines. **Class: copy and edit.**
- **(b)** The console HTML shell: `#root` and `/src/main.jsx`.
- **(c)** None.
- **(d)** Edits:
  - Line 6: `<title>pons-launcher</title>` → `<title>montra-launcher</title>` (banned hit).
  - Line 9: the favicon's path draws a "p" (`M5 12V4h3.6a2.6 2.6 0 010 5.2H7`). Replace that `d` with an "m", for example `M4 12V4l4 4 4-4v8`, and keep the rest of the data URL.
- **(e)** No tests.
- **(f)** Writes nothing.

### package.json (frontend)

- **(a)** `frontend/package.json`, 34 lines. **Class: copy and edit.**
- **(b)** Scripts kept: `dev`, `preview` and `test`. `build` loses its dApp half.
- **(c)** Dependencies dropped:
  - `@fontsource-variable/space-grotesk`: dApp only, not imported by main.jsx.
  - `ethers`: grepping `from 'ethers'` outside `src/dapp` finds nothing, and no console test imports it.
  - `lightweight-charts` and `three`: dApp only.
  
  Kept: Inter and JetBrains Mono (main.jsx 7-14), `framer-motion` (App, Step, Sequence), `react`, `react-dom`, `react-icons`, Vite, the React plugin, and the pinned rolldown and lightningcss native bindings. Locked versions: `@fontsource/*` 5.3.0, `framer-motion` 13.4.0 and `react-icons` 5.7.0 (`package-lock.json`).
- **(d)** Banned hit: line 2, the name. The new file:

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

- **(e)** The test script is unchanged: `node --test "src/**/*.test.js"`. The quoted glob needs Node 21 or later.
- **(f)** Writes nothing.

---

### src/components/Section.jsx

- **(a)** 20 lines. **Class: copy as is.**
- **(b)** Exports:
  - `export default function Section({ title, children })`: `<section><h2>{title}</h2>{children}</section>`, a non-step card.
  - `export function Busy({ busy, children, ...rest })`: a `<button>` that is disabled while `busy || rest.disabled` and shows "working…" while busy.
- **(c)** No imports.
- **(d)** No edits; no banned hits.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/Step.jsx

- **(a)** 137 lines. **Class: copy as is.**
- **(b)** Exports:
  - `export function Node({ n, state, small = false })`: the numbered node (`m.span.node.is-{state}`), with a dot when `n == null`. It flashes once on the transition into `done`.
  - `export default function Step({ n, id, title, state = 'later', chip, wait, last = false, need, railDone, label, className = '', children })`: `<section id className="stage is-{state}">` with the node, the rail fill (when not `last`; it fills when `railDone ?? state === 'done'`), `<h2>` "Step N" (or `label ?? 'Readout'`) plus the title plus the chip, then `<p className="stage-wait">{wait || need}</p>` and the children.
  
  `state` is `'done' | 'now' | 'later' | 'readout'`. No API calls.
- **(c)** Imports: `react`, `framer-motion` (`m`, `useAnimationControls`; this needs App's `LazyMotion`), `react-icons/lu` (`LuCheck`).
- **(d)** No edits; no banned hits.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/Sequence.jsx

- **(a)** 54 lines. **Class: copy and edit.**
- **(b)** `export default function Sequence({ steps, notice })`: `<nav className="plan">`, with one `<a className="station is-{state}" href="#{id}">` per step (a small Node, the title and the detail) and the travelling marker `m.span.station-here` on the `now` step. It also renders `<p className="plan-notice">{notice}</p>` when there is a notice. `steps[]` is `{ n, id, title, detail, state }`. No API calls.
- **(c)** Imports: `framer-motion` (`m`), `./Step.jsx` (`Node`).
- **(d)** Edits: line 39, `layoutId="pons-here"` → `layoutId="montra-here"` (banned hit). With two pages mounted at once, use a distinct `layoutId` per page (`montra-here-transfer` and `montra-here-launch`), or framer animates the marker across the hidden page. Pass it as a prop with a default of `montra-here`.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/Guide.jsx

- **(a)** 131 lines. **Class: copy and trim**: keep the mechanics and rewrite the prose.
- **(b)** `export default function Guide({ steps = [] })`: a `<section className="guide">` with "How this works" and a show/hide `button.link`, and when open a `<dl>` of `<div><dt><dd>` blocks. The "order of work" block lists the live `steps` (`{ key, n, title }`). No API calls.
- **(c)** Imports: `react`.
- **(d)** Edits, bottom-up:
  1. Lines 122-123: "Download a backup from step 3" → "Download a backup on the Transfer page".
  2. Lines 67-110: delete four pons blocks: the quote asset and pairs (67-83), "the dev buy is the only uncapped buy" (84-91), "Bundle wallets are capped at 5%" (92-101) and "Why 2 blocks is 32 seconds" (102-110). Replace them with Montra blocks in the same `<div><dt><dd>` shape:
     - **"Funding HYPE onto Elysium":** deposit from a plain HyperEVM wallet, never from a contract or a 7702-delegated wallet (spec §5, docs 114).
     - **"Sends are paced":** one RPC, about 18 sends a minute, so 25 wallets take about 75 s (spec §2 and §7).
     - **"Anti-snipe window":** wallet buys wait for the window to end (spec §4.5).
  3. Line 63: "it signs everything and sends nothing" → "it signs nothing and sends nothing" (spec §4, Preflight).
  4. Lines 40-48: rewrite "What it does" as: "Launches a token on Montra (Elysium, gas in HYPE) with your first buy inside the launch transaction, then buys from your bundle wallets one at a time once the launch is on chain." That fixes the banned hit on line 43 (ponsfamily.com).
  5. Lines 14-18: reword the comment ("wrong on v2…", "disperser step"). Optional.
  6. Line 12: `'pons-guide-open'` → `'montra-guide-open'` (banned hit).
- Kept verbatim: 1-11, 19-39, 49-66 (except 63), 111-121, 124-131. "ETH" at 70, 76 and 81 leaves with 67-110. Line 107 matched only because of "whether".
- **(e)** No tests.
- **(f)** Reads and writes `localStorage['montra-guide-open']` = `'yes' | 'no'`.

### src/components/Modal.jsx

- **(a)** 208 lines. **Class: copy as is.**
- **(b)** Exports:
  - `export default function Modal({ open, danger = false, title, question = 'Proceed?', confirmLabel = 'Confirm', confirmClass = '', cancelLabel = 'Cancel', confirmDisabled = false, onConfirm, onCancel, children })`: a portal dialog on `document.body`. Enter never confirms; Escape and the backdrop cancel; focus is trapped and restored; body scroll is locked; confirm shows "working…" while `onConfirm` is pending; `danger` uses the vermilion confirm.
  - `export function Fact({ label, mono = false, children })`: `<div className="modal-fact"><span>{label}</span><b className={mono ? 'addr' : ''}>…</b></div>`.
- **(c)** Imports: `react`, `react-dom` (`createPortal`).
- **(d)** No edits; no banned hits. Line 54's comment mentions "a Relay transfer"; reword it optionally ("a transfer or a launch").
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/Toaster.jsx

- **(a)** 60 lines. **Class: copy and edit.**
- **(b)** `export default function Toaster()`: `<div className="toaster" role="status">` listing at most 4 toasts (`toast toast-{kind}`, icon, tag `blocked` / `done` / `note`, message without a leading `ERROR:`). Errors clear after 8 s and others after 4.5 s, with a dismiss ×. No props, no API calls.
- **(c)** Imports: `react`, `react-icons/lu` (`LuCircleAlert`, `LuCircleCheck`, `LuInfo`, `LuX`).
- **(d)** Edits: `'pons:notice'` → `'montra:notice'` on lines 8 (comment), 30 and 31 (banned hits). It must match `api.js` line 54.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/Address.jsx

- **(a)** 150 lines. **Class: copy as is** (comment edits only).
- **(b)** Exports:
  - `export async function copyToClipboard(text) => boolean`: the Clipboard API on a secure context, else `execCommand('copy')` from an off-screen textarea. It resolves `true` only if the copy landed.
  - `export default function Address({ value, href, lead, tail, full = false, plain = false, className = '' })`: `<span className="addr-cell">` holding the shortened text (or the full text when `full`), an optional explorer link (`a.addr-text`, `.is-plain`) and a copy button (`addr-copy`, `is-copied`). It notifies `'Address copied — {value}'` or an error.
  
  No API calls.
- **(c)** Imports: `react`, `react-icons/lu` (`LuCheck`, `LuCopy`), `../api.js` (`notify`), `../format.js` (`shortAddress`).
- **(d)** No banned hits. Comments only: line 59, "send ETH to this address" → "send HYPE to this address"; line 57, "the disperser list" → drop. Callers build `href` from `health.explorer`; nothing is hard-coded here.
- **(e)** No tests.
- **(f)** Writes the clipboard only.

### src/components/BackupControls.jsx

- **(a)** 153 lines. **Class: copy and trim.**
- **(b)** `export default function BackupControls({ wallets, report, role = null, walletIds = null, label = 'Download backup' })` (after the trim).
  - **Renders:** a `.ghost` `Busy` button, disabled when the scope is empty. It opens a `danger` Modal that states the exact count and tier, offers a format select (JSON, CSV, XLSX) and requires typing `EXPORT`.
  - **Calls:** `downloadBackup({ role, walletIds, format })` → `POST /api/wallets/backup` `{ confirm: true, role? | walletIds? }`, then `report(message)` (or `report('ERROR: …')`).
- **(c)** Imports: `react`, `../api.js` (`downloadBackup`), `./Section.jsx` (`Busy`), `./Modal.jsx`, `./backupScope.js` (`resolveBackupScope`, `tierWord`). All are copied.
- **(d)** Edits, bottom-up:
  1. Line 137: `{variant === 'v2' && <option value="xlsx">…</option>}` → `<option value="xlsx">XLSX — Excel sheet: public address, private key</option>`. XLSX is offered for every backup, so `xlsx.js` keeps a caller.
  2. Lines 91-98: rewrite `scope` without tabs.
     - `selected`: "It is only the ${count} wallet${plural} you ticked — ${tabCount - count} other wallet(s) are NOT in this file."
     - `role` with `word === 'dev'`: "It is the dev wallet only — no bundle wallets."
     - `role` otherwise: "It is the bundle wallets only — the dev wallet is not in this file."
     - `all`: "It is every wallet on this account: the dev wallet and the bundle wallets."
  3. Lines 81-86: drop `${tab} ` from the three title strings ("…of ${count} selected wallet${plural}.", "…of ${count} ${word} wallet${plural}.", "…of all ${count} wallet${plural}.").
  4. Line 73: `downloadBackup({ variant, role, walletIds, format })` → `downloadBackup({ role, walletIds, format })`.
  5. Line 67: `tierWord(role, variant)` → `tierWord(role)`.
  6. Line 66: delete `const tab = variant.toUpperCase();`.
  7. Lines 60-64: `resolveBackupScope(wallets, { variant, role, walletIds })` → `resolveBackupScope(wallets, { role, walletIds })`.
  8. Line 50: delete `variant = 'v1',`.
  9. Lines 7-46 (doc comment): drop the v1/v2/V3-V8 history and the `variant` bullet (43).
- No banned hits.
- **(e)** No tests (it is a component).
- **(f)** A download through `downloadBackup`.

### src/components/backupScope.js and backupScope.test.js

- **(a)** `backupScope.js` 102 lines; `backupScope.test.js` 157 lines, 14 cases. **Class: copy and trim.**
- **(b)** Exports, after the trim:

| Export | Signature | Contract |
| --- | --- | --- |
| `tabWallets` | `(wallets) => wallet[]` | The wallets whose `role` is `'dev'` or `'bundle'`. That is the floor; nothing widens it. |
| `resolveBackupScope` | `(wallets, { role = null, walletIds = null } = {}) => { kind, wallets, tabCount }` | `walletIds` (even `[]`) wins and is intersected with the floor; `role` narrows to one tier; otherwise `all`. `tabCount` is the size of the floor. |
| `tierWord` | `(role) => 'dev' \| 'bundle' \| role \| ''` | The dialog's word for a tier. |
| `backupFileName` | `({ wallets = [], qualifier = '', ext = 'json', date = new Date() } = {}) => string` | `{n}pcs-MONTRA-{what}-{YYYY-MM-DD}.{ext}`. `what` comes from the roles held: `[qualifier \|\| (kind ? '' : 'all'), kind, 'wallet' \| 'wallets']` joined with `-`, and only `dev` or `bundle` ever becomes the word. The date is UTC. |

- **(c)** Imports: `../variant.js` (`rolesFor`) on line 1, **[NOT COPIED]**. Delete it.
- **(d)** Edits, bottom-up:
  1. Line 101: `` `${list.length}pcs-${variant.toUpperCase()}-${what}-…` `` → `` `${list.length}pcs-MONTRA-${what}-…` ``. The fixed tag keeps these files distinguishable from old `…-V1-…` and `…-V2-…` exports in the same folder.
  2. Line 98: `only === roles.dev ? 'dev' : only === roles.bundle ? 'bundle' : ''` → `only === 'dev' ? 'dev' : only === 'bundle' ? 'bundle' : ''`.
  3. Line 94: delete `const roles = rolesFor(variant);`.
  4. Line 88: delete `variant = 'v1',`.
  5. Lines 60-65: `tierWord(role)`, using the literals: `if (role === 'dev') return 'dev'; if (role === 'bundle') return 'bundle'; return role || '';`.
  6. Lines 43-44: `resolveBackupScope(wallets, { role = null, walletIds = null } = {})` and `tabWallets(wallets)`.
  7. Lines 24-27: `tabWallets(wallets)` becomes `(wallets || []).filter((w) => w?.role === 'dev' || w?.role === 'bundle')`.
  8. Line 1: delete the import.
  9. Comments 3-21, 55-58 and 67-86: drop the v1/v2/V3-V8 wording.
  
  No banned hits.
- **(e)** Test edits (14 cases; 13 kept, 1 deleted):
  - **Fixture (lines 14-28):** keep ids 1-4 (`dev`, `bundle` ×3) and replace ids 5-12 with two roles no Montra keystore holds: `{ id: '5', role: 'legacy' }, { id: '6', role: 'other' }`. This keeps the "floor" tests meaningful.
  - **Header comment (4-11):** drop "v1/v2" and "V3 through V8".
  - **Line 32**, "a v1 backup covers v1 only — not v2, not v3–v8": rename to "a backup covers the dev and bundle wallets only" and call `resolveBackupScope(ALL)`; the expectations are unchanged.
  - **Line 39**, "a v2 backup covers v2 only — not v1": **DELETE** (lines 39-42; it tests a removed variant).
  - **Line 44**, the role scope: drop `variant: 'v1'` on lines 45 and 49.
  - **Line 57**, the foreign role: roles `['legacy', 'other']`, and drop `variant: 'v1'` on line 59.
  - **Line 63**, the selection: drop `variant: 'v1'` on line 64.
  - **Line 69**, "never widens": drop `variant: 'v1'` on line 71; line 72 `walletIds: ['2', '5', '6']`.
  - **Line 77**, the empty selection: drop `variant: 'v1'` on line 80.
  - **Line 83**, "walletIds wins": drop `variant: 'v1'` on line 85.
  - **Line 93**, "tabWallets and tierWord speak the tab that was asked for": rename to "tabWallets and tierWord". Line 94 becomes `assert.equal(tabWallets(ALL).length, 4)`; lines 95-97 become `tabWallets([])`, `tierWord('bundle')` and `tierWord('dev')`; delete lines 98-101 (the v2 roles).
  - **Line 113**, single-role: `backupFileName({ wallets: w('bundle', 25), ext: 'xlsx', date: DAY })` → `'25pcs-MONTRA-bundle-wallets-2026-09-11.xlsx'`.
  - **Line 120**, the qualifier: drop `variant: 'v1'` on lines 122 and 128; expect `'3pcs-MONTRA-selected-bundle-wallets-2026-09-11.csv'` and `'3pcs-MONTRA-selected-wallets-2026-09-11.json'`.
  - **Line 137**, mixed: `wallets: [...w('dev', 1), ...w('bundle', 5)]` → `'6pcs-MONTRA-all-wallets-2026-09-11.json'`.
  - **Line 144**, singular: drop the variant; expect `'1pcs-MONTRA-dev-wallet-2026-09-11.json'`.
  - **Line 151**, "a role this tab does not own never becomes a word": `w('legacy', 2)`, drop the variant, expect `'2pcs-MONTRA-all-wallets-2026-09-11.json'` and `doesNotMatch(name, /legacy/)`. Reword the comment on lines 152-153.
- **(f)** Writes nothing (it is pure).

### src/components/xlsx.js and xlsx.test.js

- **(a)** `xlsx.js` 199 lines; `xlsx.test.js` 85 lines, 5 cases. **Class: copy as is,** both files.
- **(b)** Exports:
  - `export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'`.
  - `export function crc32(bytes) => number`: IEEE CRC-32.
  - `export function buildXlsx(rows, { sheetName = 'Sheet1', colWidths = [] } = {}) => Uint8Array`: a stored ZIP of six XML parts, with every cell an inline string and a bold header row.
- **(c)** `xlsx.js` imports nothing. The test imports `node:test`, `node:assert/strict` and `node:zlib`.
- **(d)** No edits; no banned hits. The test's `method` matches are only "method" and are not banned.
- **(e)** All five cases kept: lines 36 (crc32), 42 (valid ZIP), 61 (inline strings, escaped), 73 (column widths) and 81 (sheet name cleaned).
- **(f)** Writes nothing.

### src/components/LogoField.jsx

- **(a)** 123 lines. **Class: copy and trim** (`pick()` is rewritten).
- **(b)** `export default function LogoField({ value, onChange })` (after the trim).
  - **Renders:** `div.wide.logo` with a "Logo" caption, a `label.logoConfirm` checkbox that unlocks the picker, a hidden `<input type=file accept=…>`, `span.logoBox` (`img.logoThumb` or `span.logoThumb.empty`, `span.logoMeta` with a `.ghost` choose/replace button and a `span.hint` / `span.logoError`) and a ✕ clear.
  - **No API call after the trim.** Today it calls `uploadLogo` → `POST /api/logo`.
  - `value` becomes `{ name, type, size, width, height, dataUrl } | null` and is handed to `onChange`. LaunchForm puts `value.dataUrl` in the `POST /api/launch/preflight` body; the backend uploads it to Montra's `POST /api/metadata/image` at preflight (spec §4.4).
- **(c)** Imports: `react`, and `../api.js` (`uploadLogo`), which is removed. New: `import inputLimits from '../../../shared/inputLimits.js'` (default import, per the shared convention) for the accepted types, the 2 MB cap and the 64×64 minimum.
- **(d)** Edits, bottom-up:
  1. Line 112: `` `${fileName || 'PNG, JPEG, WebP or GIF'} · 5 MB max` `` → `· 2 MB max`, taken from `inputLimits`. Show `value.name` instead of `value` when one is set.
  2. Line 91: "…moderated and uploaded to public IPFS." → "…uploaded through Montra's metadata API and pinned to public IPFS once the launch is seen." (docs 794).
  3. Lines 67-81: replace the preview-and-upload block. Show the preview with `URL.createObjectURL(file)`; read the dimensions with `createImageBitmap(file)` and `fail('Images must be at least 64×64.')` below the minimum; read a data URL with `FileReader`; then call `onChange({ name, type, size, width, height, dataUrl })`. Delete `onUploading` (lines 71 and 80) and `gatewayUrl` (75).
  4. Lines 64-66: the type list and size come from `inputLimits`; the message is "Images must be 2 MB or smaller."
  5. Lines 12 and 11: `MAX_BYTES = 5 * 1024 * 1024` and `ACCEPT` → from `inputLimits`.
  6. Lines 14-18: drop the `onUploading` comment; the signature becomes `({ value, onChange })`.
  7. Lines 4-10: rewrite the comment without "ponsfamily" (line 4) or "pons'" (line 8), both banned hits.
  8. Line 2: delete the `uploadLogo` import.
  9. `onChange('')` on lines 44, 53 and 63 → `onChange(null)`.
- **(e)** No tests.
- **(f)** Writes nothing. Its object URLs are revoked on unmount.

### src/components/Share.jsx

- **(a)** 97 lines. **Class: copy and trim.** The helpers are kept; the default component is rewritten.
- **(b)** Exports:
  - `export function pct(bps) => string`: bps → `'0%'` / `x.xxxx%` / `x.xxx%` / `x.xx%`.
  - `export function pctRange(lo, hi) => string`: "1.94–4.24%", collapsing equal ends.
  - `export function tokens(n) => string`: a rounded, locale-formatted count.
  - `export default function Share({ leg, exact, title })`: a share cell. Its props after the rewrite depend on `shared/supplyShare.js`.
- **(c)** No imports.
- **(d)** Edits:
  - Lines 1-36 (`pct`, `pctRange`, `tokens`): keep. In the comment on line 3, `shared/bundleShare.js` → `shared/supplyShare.js`.
  - Lines 38-97 (the default `Share`): rewrite. Today's semantics are pons's: a "lands first / lands last" range because every buy was broadcast at once (66-71), the `exceedsWallet`/`exceedsTx` cap with "reverts · gas wasted" (64, 78-82, 87-94), and `≈` for a v1 estimate.
  - On Montra, buys are sent one at a time in table order after the launch lands. Preflight's cumulative quote gives each wallet an exact figure on a row with no anti-snipe window (spec §4.8), and there is no per-wallet cap. Keep only `<span className="share">{exact ? '' : '≈'}{pct(leg.bps)}</span>` with a `title` from `tokens(leg.tokens)`.
  - The field names come from `shared/supplyShare.js` (§1.5.10). Delete the `.over` / `b.reverts` usage.
  - No banned hits.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/HistoryPanel.jsx

- **(a)** 34 lines. **Class: copy and trim.**
- **(b)** `export default function HistoryPanel({ entries, explorer })`: `Section "History"` with `div.history`. When there are no entries it shows an empty line; otherwise one line per entry: the date (`at`, 19 characters), an explorer link `${explorer}/address/${token}` labelled by `params?.symbol || token`, the amounts, `filled/total` from `buys[].status === 'confirmed'` and "· DRY RUN". No API call; App and LaunchPage load `GET /api/launches?limit=15`.
- **(c)** Imports: `./Section.jsx`.
- **(d)** Edits:
  - Line 26: delete (`sameBlock` has no Montra meaning).
  - Line 25: `· dev {e.devBuyEth} + bundle {e.totalBuyEth} ETH ·` → `· first buy {e.firstBuyAmount} + wallets {e.walletBuyTotal} {e.quoteSymbol} ·`. These are the history fields of §1.5.4, written by `jobs/launch.js` through `store/history.js` (§2.8).
  - Line 8: "Every launch and dry run is recorded here once it runs." This is fine.
  - No banned hits.
- **(e)** No tests.
- **(f)** Writes nothing.

### src/components/ActivityPanel.jsx

- **(a)** 238 lines. **Class: copy and trim.**
- **(b)** `export default function ActivityPanel({ credential, admin = false, me = '' })` (after the trim; `explorer` goes).
  - **Calls:** `GET /api/activity?limit=100[&kind=K][&user=ID]` (debounced 400 ms after a credential change), and `GET /api/users` only when `admin && credential`.
  - **Renders:** `<details className="disperse-panel">` holding:
    - a summary with a count and an "X's log — not yours" marker;
    - the lede;
    - an admin "reading" select;
    - a `.notice.warn` block when viewing another user's log;
    - quiet filter chips;
    - `div.table-scroll[data-elsewhere]` > `table.activity-list` with rows `tr[data-kind]` (date, `span.tag.{moved|keys|seen}`, the summary, failed counts, and failed results with their full addresses).
- **(c)** Imports: `react`, `../api.js` (`api`), and `./Address.jsx`, which is no longer used after the trim. Delete it.
- **(d)** Edits, bottom-up:
  1. Lines 212-217: delete the `e.contracts` explorer links (contract deploys no longer exist).
  2. Line 173: `['', 'fund', 'sweep', 'deploy', 'wallets', 'export']` → `['', 'fund', 'sweep', 'sell', 'launch', 'wallets', 'export']`. It must equal the kinds the trimmed `store/activity.js` records; drop `'deploy'` in any case.
  3. Line 124: "Funding, sweeps, contract deploys, wallets and key exports" → "Funding, sweeps, sells, wallets and key exports". Launches are logged here too (§1.5.5), so also edit line 125, "Launches have their own panel below".
  4. Line 35: drop `explorer`.
  5. Lines 8-15, `KINDS`: delete `deploy: 'built',` and add `sell: 'moved', launch: 'moved'` (both exist, §1.5.5).
  6. Line 3: delete the Address import.
  
  No banned hits.
- **(e)** No tests.
- **(f)** Writes nothing locally. Server-side, reading another user's log writes an `admin` entry to the admin's own log.

### src/components/ResultPanel.jsx

- **(a)** 166 lines. **Class: copy and trim** into a generic readout. The launch-specific figures are **rewritten** into the new `PreflightPlan.jsx` / `LaunchResult.jsx` (spec §3), reusing the `.stats` markup cut from here.
- **(b)** `export default function ResultPanel({ step, output })`. `step` holds the props for `Step`; App passes `{ id: 'readout', title: 'Result', state: 'readout', chip: 'updated HH:MM:SS' | null, railDone }`. `output` is a string (shown as `<pre>`) or a payload. It renders `Step` > [`<pre>`] or [the warnings `.notice.warn` + `<details>`, with a `summary.hint` of "full response" or "response · N items" and a `<pre>` of the JSON]. No API calls.
- **(c)** Imports: `./Step.jsx`, and `./Share.jsx` (`pct`), which is no longer used after the trim. Delete it.
- **(d)** Edits, bottom-up:
  1. Lines 126-143: delete the over-cap notice. Line 137's `{b.amountEth} ETH` goes with it.
  2. Lines 92-124: delete the preflight-plan stats: token, bundle count, `totalBuyEth`, `devBuyEth`, share. This is the pattern `PreflightPlan.jsx` reuses: `div.stats` > `div.stat` > `<span>label</span><b>value</b>`.
  3. Lines 42-90: delete the strand/mismatch/overtake notice (42-59) and the result stats (60-90: launch status, buys confirmed, `sameBlock` "In launch block", `overtook`). This is the pattern `LaunchResult.jsx` reuses: `div.stat.ok` / `div.stat.bad`, plus `.notice.danger` for anything to check.
  4. Lines 27-28: delete `buys` and `overCap`.
  5. Line 2: delete the `pct` import.
  6. Lines 4-12: comment; drop "a cap breach".
  
  Kept: 1, 13-26, 29-41, 145-166. `summarised` (line 34) stays `Boolean(result || inner?.token)`. No banned hits; line 158 has two `response` false positives.
- **(e)** No tests.
- **(f)** Writes nothing.

## 4. Frontend: panels and helpers

Source is `D:\projects\pons-launcher\frontend\src\components\` at commit `661bf99`. Every line number is pons-launcher's, and every range was checked against the file. **Apply deletions bottom-up**, so the earlier line numbers stay valid while you work. Destinations are under `D:\projects\montra-launcher\frontend\src\components\`.

### Decisions in this part

These are on top of the fixed decisions (roles `dev`/`bundle` only, no variants, nothing for pairs, dispersers, Relay or seasoned wallets, ETH → HYPE).

1. **`pacedFunding.js` is dropped.** Funding is now a server-held job (`POST /transfer/fund`) paced by `send/scheduler.js`. A browser loop that posts one transfer at a time would go around the job's ledger and the scheduler, and every line of it is tied to the disperser (`:43-47`, `:57`).
2. **`topUpPlan` (in `fundShortfall.js`) is dropped.** The job's "top up to" mode sends only the difference, server-side (spec §5). If the browser rewrote the Fund column down to the remainder and the job then topped up *to* that remainder, every partly funded wallet would end up **under**-funded. `fundShortfall()` stays, as a read-only preview.
3. **`pairBalance.js` becomes `decimal.js`.** Only `toUnits` and `fromUnits` are kept. `pairStatus` and `pairShortfall` are dropped under the fixed decisions, but lines `:56-87` are the template for the new ERC-20 quote-balance column ("holds X, its buy needs Y").
4. **`quoteAsset.js` becomes `stepPlan.js`.** What survives is the step machinery: `ALL_STEPS`, `stepOrder`, `stepName`, `stepNeed`, `listOf`, `fundGate`, `launchGate`, with nothing about quote assets left in it. **App.jsx (§3) imports it**, and after the trim only `stepOrder` and `stepNeed` remain of the eight names App imports today (`App.jsx:21-30`). The steps are `['dev', 'wallets', 'fund', 'launch', 'sell']`. The sweep is an unnumbered panel after Fund, as the sweep button was in pons step 4. **`stepPlan.js` also receives `resolveSteps(plan)`,** the state machine §3 lifts out of `App.jsx` (§1.5.8), and its tests go in `stepPlan.test.js`.
5. **"all − gas" buy mode is cut.** Spec §4 asks for "an amount for each selected bundle wallet", so there is no mode column, no `allMode`, and `willBuy` is simply `amount > 0`.
6. **USD market cap is cut.** There is no `/eth-price` route in spec §9. Bring it back only if `shared/supplyShare.js` returns a market cap and a HYPE/USD source is added; Montra's `/api/config` carries `quotes[].usd`.
7. **The routes these panels call but spec §9 lacks** (the recommendations are in §1.6):
   - `GET /gas`, which WalletsPanel uses to size the per-wallet gas reserve;
   - a sell-candidates list (pons `GET /sellable`);
   - a way to find a running fund, sweep or sell job after the tab is reopened (spec §9 only has `GET …/:id`).
   
   Suggestions: carry the gas figures on `GET /health` or `GET /montra/menu`, and add `GET /transfer/fund`, `GET /transfer/sweep` and `GET /sell` returning the caller's latest job.
8. **Rows contract (App-owned, §3; fixed in §1.5.9).** Today a row is `rows[walletId] = { fund, mode, buy }`. It becomes `{ fund, fundQuote, buy }`:
   - `fund` is HYPE, `fundQuote` is the quote token on an ERC-20 row, and `buy` is in the row's quote.
   - `setRow(id, patch)` merges the patch into the row.
   - Wallet objects carry `balanceHype` (renamed from `balanceEth`), plus `quoteBalance` and `tokenBalance` per spec §9 `GET /wallets`.
9. **The ETH sweep after editing.** Each kept file must return nothing for `grep -nE '\bETH\b|[a-z]Eth\b|Eth[A-Z]|\beth\(' <file>`. The console has no `ethers` import, so there is no `formatEther` or `parseEther` to exempt.

---

### `frontend/src/components/DevWalletPanel.jsx`

**Class: copy and trim** → `components/DevWalletPanel.jsx`

- **(a)** 334 lines.
- **(b) Exports.** `export default function DevWalletPanel({ step, wallets, explorer, reload, report, variant = 'v1' })` is step 1: generate, import or delete the single `dev` wallet, back it up, and show its address and balance.
  - **Props, as App passes them (`App.jsx:1179-1186`):**
    - `step`: the `{id, title, state, …}` object from App's `step('dev')`;
    - `wallets`: the `GET /wallets` array;
    - `explorer`: a string from `health.explorer`;
    - `reload`: `loadWallets`;
    - `report`: writes to the readout;
    - `variant`: cut.
  - **API calls** (all three exist in spec §9, so the bodies don't change apart from the literals):
    - `POST /wallets/generate {count: 1, role, label}` (`:60`);
    - `POST /wallets/import {privateKeys: [key], role, label: 'dev'}` (`:74-78`);
    - `DELETE /wallets/:id` (`:93`).
  - **Renders:**
    - the lede;
    - a row with Generate, Import and the full address with its balance;
    - a masked import field;
    - a row with two `BackupControls`, a spacer and Delete;
    - an empty-wallet `notice warn`;
    - a delete `Modal`: facts, the archive paragraph, a balance `notice danger`, and the token hint.
- **(c) Imports.**
  - `react`, `../api.js`, `./Step.jsx`, `./Section.jsx` (`Busy`), `./Modal.jsx` (`Modal`, `Fact`), `./BackupControls.jsx` and `./Address.jsx` are all copied.
  - `../variant.js` **[NOT COPIED]** (`:8`).
- **(d) Edits:**
  - Delete `:8` (the `rolesFor` import) and `:46` (`const roles = rolesFor(variant);`).
  - `:45`: drop `, variant = 'v1'` from the signature.
  - `roles.dev` → `'dev'` at `:54`, `:60` (both `role` and `label`), `:76` and `:210` (`role="dev"`).
  - `:206` and `:208`: remove `variant={variant}` from both `<BackupControls>`. BackupControls loses `variant` (§3).
  - `:12`: `const eth = …` → `const hype = …`, and rename the calls at `:156`, `:271` and `:309`.
  - `balanceEth` → `balanceHype` at `:105`, `:156`, `:231`, `:271` and `:309`.
  - The ETH words become HYPE at `:156`, `:236`, `:271`, `:306` and `:309`. The comments at `:43`, `:227` and `:249` follow, and `:303` likewise.
  - `:109-113`, the lede: drop "no cap applies to" and "the disperser deploy". Suggested text: "The dev wallet signs the launch and makes the creator's first buy inside it. It also pays for everything else here (the launch fee, the funding run and the gas), so it is generated first and funded first." In the doc comment, `:17-18` drop "the disperser deploy".
  - `:227-245`: replace the two `<li>` with the spec §5 funding rule:
    - "Deposit HYPE to Elysium from a **plain** HyperEVM wallet; it arrives in 6-44 s."
    - "Never deposit from a contract or an EIP-7702-delegated wallet: those funds are credited to an address no key controls (docs 114)."
    - "It needs the launch fee, the first buy, whatever the bundle wallets are funded with, and gas."
    
    The spec wants this rule shown always. Draw it as a plain `notice` whenever a dev wallet exists, and keep `warn` only for the empty case.
  - `:322-330`, the token hint: "Step 6 sells what the bundle wallets hold" → "Selling uses the bundle wallets and never this one". `/wallets` now carries token balances, so drop "the console tracks the native balance only".
- **(e) Tests:** none.
- **(f) Writes:** nothing. The key download is BackupControls (§3).
- **Size:** 11 ETH words, 5 `balanceEth`, 4 `eth(` calls. No banned strings.

---

### `frontend/src/components/WalletsPanel.jsx`

**Class: copy and trim. This is the riskiest file.** → `components/WalletsPanel.jsx`. About 984 of the 2,645 lines survive.

- **(a)** 2,645 lines.
- **(b) Exports.** `export default function WalletsPanel({ step, wallets, rows, setRow, share, shareBlocked = null, reload, report, pair = null, live = false, nums = {}, variant = 'v1' })` is step 2: generate and import bundle wallets, the table every later step reads (per-row Fund and Buy, the share of supply), auto-fill, backups and bulk delete.
  - **Props, as App passes them (`App.jsx:1197-1210`):**
    - kept: `step` (`step('wallets')`), `wallets`, `rows`, `setRow(id, patch)`, `share` (App's supply-share result), `reload`, `report`, `live`, and `nums` (step key → number);
    - cut: `shareBlocked`, `pair` and `variant`;
    - new: `quote = { symbol: 'HYPE', decimals: 18, native: true }` (the quote of the chosen menu row) and `maxWallets = 25` (from health or config).
  - **`share` fields the kept code reads**, which `shared/supplyShare.js` or App must provide:
    - `share.buys[] {key, estBps}`;
    - `share.dev {estBps, estTokens}`;
    - `share.exact`;
    - `share.bundle {bps, eth, tokens}`, where `eth` should become `amount`;
    - `share.total {eth, bps}`;
    - `share.pairSymbol`, which should become `quoteSymbol`.
    
    Not read any more: `marketCap`, `over`, `caps` and `graduation`.
  - **API calls, and what replaces each:**

| Line | Call | Fate |
| --- | --- | --- |
| `:227` | `GET /eth-price` | cut (decision 6) |
| `:247`, `:563` | `GET /gas` → `{buyGasEth, sellGasEth}` | keep the code; **no spec route** (decision 7). Rename the fields `buyGasHype` / `sellGasHype` |
| `:299`, `:334` | `GET /wallets/pair-quote?pairToken&ethIn&pairIn` | cut |
| `:366`, `:418` | `GET /v4/seasoned` | cut |
| `:407` | `POST /wallets/claim-seasoned {count, variant}` | cut |
| `:614` | `POST /wallets/swap-to-pair {variant, pairToken, targets, dryRun}` | cut |
| `:732` | `GET /wallets/pair-from-balance?pairToken&variant&sells` | cut |
| `:1015` | `DELETE /wallets/:id`, one at a time | keep (spec §9) |
| `:1184` | `POST /wallets/generate {count, role, label}` | keep: `role: 'bundle', label: 'bundle'` |
| `:1319` | `POST /wallets/import {privateKeys, role}` | keep: `role: 'bundle'` |

- **(c) Imports.**
  - Copied: `react`; `../api.js` (`api`, `notify`); `./Step.jsx`; `./Section.jsx`; `./Address.jsx`; `./Modal.jsx`; `./Share.jsx` (`Share`, `pct`, `tokens`); `./BackupControls.jsx`.
  - `./autoFill.js` (`:9`) is copied, trimmed: import only `splitTotal` and `fillAction`.
  - **[NOT COPIED]:** `./pairBalance.js` (`:10`), `../variant.js` (`:11`), `./pairCurve.js` (`:12-14`), and `./fundShortfall.js`'s `topUpPlan` (`:15-18`).
- **(d) Section map**, top to bottom. "Cut" means delete the lines.

| Lines | What it is | Verdict and edit |
| --- | --- | --- |
| 1-8 | React, api, Step, Busy, Address, Modal, Share and BackupControls imports | keep |
| 9 | autoFill import | edit → `import { splitTotal, fillAction } from './autoFill.js';` |
| 10-18 | pairBalance, variant, pairCurve, topUpPlan imports | cut |
| 20-22 | `eth` formatter | keep, rename to `hype` (every `eth(` call below follows) |
| 24-46 | doc comment | keep, but drop the import-role history (`:41-45`) |
| 47-52 | `MC_PROBE_ETH` | cut |
| 54-59 | `READING_STALE_MS` (top-up) | cut |
| 61-75 | `usdMc` | cut (decision 6) |
| 77-102 | props | keep `step, wallets, rows, setRow, share, reload, report, live, nums`; cut `:83-86` (`shareBlocked`), `:89-95` (`pair`) and `:101` (`variant`); add `quote`, `maxWallets` |
| 103 | `rolesFor(variant)` | cut; the literals `'dev'` / `'bundle'` take its place |
| 104-107 | `count, showImport, keys, busy` | keep |
| 108-115 | seasoned state | cut |
| 116-123 | ETH price state | cut |
| 124-127 | `totalBuy`, `gas` | keep |
| 128-133 | `fill` (the paired fill readout) | cut |
| 135-212 | basis, ETH total, rate, mcRate, balPlan, reading, fundTarget | cut |
| 214-221 | reading-expiry effect | cut |
| 223-242 | `/eth-price` poll | cut |
| 244-253 | `/gas` read | keep (endpoint per decision 7) |
| 255-372 | pair-change reset, pair-quote, MC rate, `/v4/seasoned` | cut |
| 373-383 | `picked, deleting, now, outcome` | keep |
| 385-395 | `act()` | keep as is |
| 397-427 | `claimSeasoned` | cut |
| 429-431 | `bundle` whitelist | keep; `roles.bundle` → `'bundle'` |
| 433-443 | `visible` | keep; `roles.dev` / `roles.bundle` → literals; cut the comment at `:436-442` ("one file holding both launchers") |
| 445-447 | `SELL_RESERVE = 10` | keep |
| 449-454 | `MAX_BUNDLE = 31`, `bundleRoom` | edit: delete `:449-452` (the exemption-list comment); `:453` → `const MAX_BUNDLE = maxWallets;` |
| 455-457 | `fundedBundle` | keep; `balanceEth` → `balanceHype` |
| 459-468 | `reservePerWallet`, `fundNeeded` | keep; `:464-467` comment cut; `:468` drop `!pair &&`; `buyGasEth` / `sellGasEth` → `…Hype` |
| 470-474 | `buyUnit` | edit → `const buyUnit = quote?.symbol \|\| 'HYPE';` |
| 476-484 | `quotedPair` | cut |
| 486-490 | `pairPlaces` | edit → `const buyPlaces = Math.min(6, Number(quote?.decimals) \|\| 6);` |
| 492-506 | `heldPairPlan`, `topUp`, `topUpIdle` | cut |
| 508-519 | `filler = fillAction(…)` | edit → `fillAction({ symbol: buyUnit, bundleCount: bundle.length, totalBuy })` |
| 521-540 | `gasShortHolders` | cut |
| 542-552 | distribute doc | keep `:542-546`; cut `:547-552` |
| 553-593 | `distribute()` | keep `:553-577` (`:576` `pairPlaces` → `buyPlaces`) and the native branch `:579-592` without its `if (!pair) {` wrapper: delete `:579` and the closing `}` at `:593`, and `:584-586` (`forgetFundTargets`). On an ERC-20 row `:582` becomes `setRow(w.id, { buy: String(buy), fund: reserve.toFixed(6), fundQuote: String(buy) })`; on HYPE, `{ buy: String(buy), fund: (buy + reserve).toFixed(6) }`. Drop `mode: 'fixed'` (decision 5). In `:588-591` ETH → `buyUnit` |
| 594-672 | paired branch of `distribute` | cut. **Keep `:673`**: it is the `}` that closes `distribute()` |
| 675-958 | `takeConverted`, `priceFromBalance`, `applyBalancePlan`, `fillFromHeldPair`, `forgetFundTargets`, `readForTopUp`, `applyTopUp`, swap note | cut |
| 960-998 | `chosen`, `chosenEth`, `chosenFunded`, select-all box, prune effect, `tick` | keep; `:967-968` `balanceEth` → `balanceHype`; `:985` `roles.bundle` → `'bundle'` |
| 1000-1043 | `runDeletes`: sequential `DELETE`, outcome | **keep as is** |
| 1045-1058 | `legs`, `allMode`, `buyingCount` | keep `:1045-1048` and `:1055-1058`; cut `:1049-1054` (`allMode`, decision 5) |
| 1060-1082 | `nativeQuote`, `unit`, `toEth`, `dollarsBlocked` | keep only `:1077` as `const unit = share?.quoteSymbol \|\| buyUnit;`; cut the rest |
| 1084-1088 | `pending`, `pendingEth`, `pendingFunded`, `one` | keep; rename `balanceEth` / `pendingEth` to the Hype forms |
| 1090-1098 | `<Step>` and the lede | keep the wrapper. Rewrite `:1092-1097`, which describes the 5% cap and the restriction window: "Each bundle wallet buys after the launch lands, one at a time, behind the creator's first buy. The table is where the run is sized: what each wallet is funded with in step {nums.fund}, what it buys in step {nums.launch}, and its share of supply." |
| 1100-1122 | the "which table" hint | cut the paired branch `:1108-1115`; rewrite the native branch `:1116-1120` for HYPE, and add an ERC-20 branch: "Priced in {quote}. Buy is {quote}; Fund sends HYPE for gas and {quote} for the buy, both from the dev wallet in step {nums.fund}." |
| 1124-1152 | stats: wallets, funded, bundle buy | keep; `:1134`/`:1139` use `MAX_BUNDLE`; `:1151` `share.bundle.eth` → `share.bundle.amount` |
| 1153-1165 | Predicted MC tile | cut (decision 6) |
| 1166-1205 | the Create row | keep; `:1181` title text; `:1186-1187` → `role: 'bundle', label: 'bundle'` |
| 1207-1249 | the Seasoned row | cut |
| 1251-1295 | the Utility row: Refresh and three `BackupControls` | keep; remove `variant={variant}` at `:1278`, `:1280` and `:1288`; `:1282` `role={roles.bundle}` → `role="bundle"` |
| 1297-1331 | the import textarea | keep; `:1321` `role: 'bundle'` |
| 1333-1358 | the "one control" comment | cut |
| 1359-1361 | `.pair-fund` box and its title | keep; `:1361` drop the pair suffix → `Fill the Buy column · in {buyUnit}` |
| 1362-1387 | "Size from" basis select | cut |
| 1388-1423 | the Total buy field | keep; remove the guard at `:1388` (`{filler.basis === 'pair' && (`) **and its matching `)}` at `:1423`**; cut `:1397-1412` (the comment and the pair `title`) |
| 1425-1444 | the ETH field | cut |
| 1446-1472 | the action button | keep; `busy={busy === 'auto-fill'}`, `onClick={distribute}`; cut `:1451-1457` and `:1460-1468` |
| 1473-1509 | hint | keep `<span className="hint">{filler.why \|\| …native text :1504-1507…}</span>`; cut `:1476-1502`; ETH → HYPE |
| 1511-1531 | the `.convert` readout | keep `:1515-1530`: `:1515` `(pair \|\| fundNeeded > 0)` → `fundNeeded > 0`, and `:1519` drop `!pair &&`; ETH → HYPE at `:1521`. On an ERC-20 row the line becomes "Dev wallet needs ≈ X {quote} for the buys and Y HYPE of gas" |
| 1532-1832 | paired readouts and the balance plan | cut |
| 1833-1836 | closers of `.convert` and `.pair-fund` | keep (matching) |
| 1838-1932 | the "send only what is missing" box | cut (decision 2) |
| 1934-1961 | table head up to Balance | keep; `:1961` → `Balance (HYPE)` |
| 1962-1975 | pair column `<th>` | cut. Add new `<th>` cells: `{quote.symbol}` when `!quote.native`, and `Token` (spec §5 shows HYPE, quote and token balances) |
| 1976-1987 | Fund, Buy mode, Buy amount, Supply share | `:1976` → `Fund (HYPE)`, plus `Fund ({quote})` on an ERC-20 row; cut `:1977` (Buy mode); `:1978-1981` comment cut; `:1982` → `Buy ({buyUnit})` |
| 1989-1997 | empty row | keep; fix `colSpan` to the new column count |
| 1998-2033 | row map, checkbox, role, address, balance | keep; `:2000` `roles.dev` → `'dev'`; `:2001` `balanceEth` → `balanceHype`; `:2008` `roles.bundle` → `'bundle'` |
| 2034-2120 | pair balance cell | cut. Its spans (`bal short` + `.gap`, `bal has`, `bal zero`) are the visual pattern for the new quote-balance cell |
| 2121-2137 | Fund input | keep; cut `:2130-2133` (`forgetFundTargets`). Add a second input bound to `fundQuote` on an ERC-20 row |
| 2138-2148 | Buy mode select | cut (decision 5) |
| 2149-2162 | Buy amount input | keep; cut `:2155-2158` (the `all` disable and the value guard) → `value={row.buy ?? ''}` |
| 2163-2178 | share cell (`Share` leg) | keep. Tooltip `:2172` "the dev buy" → "the first buy" |
| 2179-2200 | per-row MC line | cut |
| 2201-2218 | delete ×, row and table closers | keep |
| 2220-2244 | `shareBlocked` notice | cut |
| 2246-2267 | share notice head (tally) | keep. `:2247` className → `notice`, since `over` and `graduation` are gone; `:2266` "dev buy" → "first buy" |
| 2268-2324 | MC headline and price input | cut `:2268-2285` and `:2288-2324`. **Keep `:2286`**: it is the `</h3>` |
| 2325-2334 | summary `<li>` | keep; `share.bundle.eth` / `share.total.eth` → `.amount` |
| 2336-2346 | the "broadcast together" `<li>` | rewrite: sends are one at a time after the launch lands, so each row is priced behind the first buy and every row above it (spec §4.8) |
| 2348-2363 | exact-vs-estimate (pons curve and v3) | replace with one `<li>`: "Exact to 1 wei on a row with no anti-snipe window; with a window, the buys are planned for when it ends, at the full pool fee." |
| 2365-2442 | pair curve, dollars, all-gas, cap breach, graduation | cut |
| 2443-2445 | notice closers | keep |
| 2447-2470 | bulk-delete bar | keep; `chosenEth` → `chosenHype`; ETH → HYPE at `:2463` and `:2467` |
| 2472-2497 | delete outcome notice | keep as is |
| 2499-2642 | the delete `Modal`: facts, archive text, funded `notice danger`, token hint | keep. ETH → HYPE at `:2526`, `:2531`, `:2532`, `:2574-2576`, `:2585` and `:2609`; `balanceEth` → `balanceHype`; `:2595` and `:2629` `roles.dev` → `'dev'`; "step 4" at `:2602` → `step {nums.fund}`; "step 6" at `:2631` and `:2638` → `step {nums.sell}` |
| 2643-2645 | closers | keep |

  - **Banned strings:** none in this file. After the trim, about 45 ETH words and 23 `…Eth…` identifiers remain in the kept ranges, plus 13 `eth(` or `balanceEth` uses after `:960`.
- **(e) Tests:** none. No component has a test.
- **(f) Writes:** nothing. The key exports are BackupControls (§3).

---

### `frontend/src/components/FundPanel.jsx`

**Class: rewrite** → `components/FundPanel.jsx` (the fund job) plus a new `components/SweepPanel.jsx` (the sweep job). Keep only the patterns listed under (d).

- **(a)** 755 lines.
- **(b) Exports.** `export default function FundPanel({ step, wallets, rows, dispersers, reload, report, pair = null, nums = {}, variant = 'v1' })` is pons step 4: paced disperser funding (v1), Relay untimed and timed funding (v2), and the Sweep button.
  - **Props, as App passes them (`App.jsx:1211-1221`):**
    - kept: `step`, `wallets`, `rows`, `reload`, `report`, `nums`;
    - cut: `dispersers`, `pair`, `variant`;
    - new: `quote` and `live`.
  - **API calls, all replaced:**

| Today | Replaced by |
| --- | --- |
| `POST /fund {targets:[{walletId, amountEth}], variant:'v1', viaDisperser:true, disperser}` (via `runPacedFunding`, `:147`) | `POST /transfer/fund { mode: 'exact' \| 'topUp', targets: [{ walletId, hype, quote? }] }` → `{ id }`, then `GET /transfer/fund/:id` |
| `POST /v2/relay/fund {targets}` (`:198`) | none (Relay) |
| `GET /v2/relay/timed-fund` (`:235`, `:250`, 10 s poll) | `GET /transfer/fund/:id` while a job is not terminal |
| `POST /v2/relay/timed-fund/start {targets, intervalMinutes, walletsPerTick}` (`:663`) | `POST /transfer/fund` |
| `POST /v2/relay/timed-fund/resume` (`:662`) | `POST /transfer/fund/:id/resume` |
| `POST /v2/relay/timed-fund/stop` (`:683`) | `POST /transfer/fund/:id/stop` |
| `POST /sweep {includeTokens, tokenAddress, variant}` (`:522`) | moves to SweepPanel: `POST /transfer/sweep { walletIds, token? }` → `{ id }`, then `GET /transfer/sweep/:id`, `POST …/:id/stop\|resume` |

  - **Renders today:**
    - the lede;
    - the pair hint;
    - a button row: the paced send, the Relay send or its lock, Stop, the gate hint, the sweep controls;
    - the blind-504 notice, the untimed-limit notice, the timed row, the rate row, the Relay runs table.
- **(c) Imports.**
  - Copied: `react`, `react-icons/lu` (`LuTriangleAlert`), `../api.js`, `./Step.jsx`, `./Section.jsx`, `./Address.jsx`.
  - `./quoteAsset.js` `fundGate` (`:21`) → `./stepPlan.js`.
  - **[NOT COPIED]:** `../variant.js` (`:6`), `./pacedFunding.js` (`:8`), `./timedRate.js` (`:11-18`), `./quoteWindow.js` (`:24`).
- **(d) What to keep from it:**

| Lines | Piece | Use in the new FundPanel / SweepPanel |
| --- | --- | --- |
| 38-43 | `when(value)` | copy as is (formats `nextAt` / `updatedAt`) |
| 48-65 | `jobRate`, `timedSummary(job)` | adapt as `jobSummary(job)` over the new job status (`running` / `stopped` / `complete` / `failed`): "X/Y done … next …", "stopped at X/Y", "complete: X/Y sent, N failed"; drop `jobRate` (no wallets-per-tick) |
| 159-177 | `act(name, fn)` | copy; delete `:164-168` and `:171` (Relay); the `setTimeout(reload, 3000)` stays |
| 245-266 | the 10 s `setInterval` poll effect with the `alive` guard | the polling pattern: poll `GET /transfer/fund/:id` every 2-3 s while running, stop on a terminal status; reload balances on each landed step |
| 268-277 | `targets` whitelist and `total` | copy: `.filter((w) => w.role === 'bundle')`, `.map((w) => ({ walletId: w.id, hype: rows[w.id]?.fund, quote: rows[w.id]?.fundQuote }))`, keep a target if either is > 0 |
| 297-302 | `fundGate(…)` | copy as `fundGate({ targets: targets.length, nums })` |
| 347-364 | `<Step {...step}><p className="lede">` | keep the shell. New text: "Sends HYPE (and, on an ERC-20 quote, the quote token) from the dev wallet to each bundle wallet, one at a time, about every 6.5 s, as a job the server holds, so this tab may close. Blank rows are skipped." |
| 430-448 | `Busy` Start + `.spend` Stop | the visual pattern for Start / Stop; the label "Send X HYPE to N wallets" |
| 452-455 | gate hint `<span className="hint">{gate.why}</span>` | copy |
| 494-531 | the sweep row: the "also sweep tokens" checkbox, token input, `.spend` "Sweep back to dev" | → **SweepPanel**: wallet selection (default: every bundle wallet holding anything), a token field defaulting to the latest launch, the `.spend` button, a job poll. Spec §5's order (token → quote → HYPE last) is the server's |
| 607-692 | the timed row: labelled selects, Start/Resume `Busy`, `.spend` Stop, "server keeps running if this tab closes" summary | the visual pattern for the job row (Start/Resume/Stop and the summary) |
| 710-752 | the runs table (`table-scroll`, `wallet-list`, `fund-state is-part` / `is-wait` / `is-in`) | the per-wallet job table: wallet, asset, amount, tx (explorer link), state |

  - **New, with no source:**
    - the "send exactly / top up to" mode toggle;
    - the top-up preview from `fundShortfall()`, once with `balanceKey: 'balanceHype'` and again with `balanceKey: 'quoteBalance', fundKey: 'fundQuote'`;
    - the dev wallet's remaining 600-a-day non-trade budget (spec §5), from the job or `/health`.
  - **Drop:** the rest. That includes `:74-83`, `:86-157`, `:179-230`, `:279-292`, `:303-345`, `:366-429`, `:457-492`, `:534-605` and `:695-708`.
  - **Banned strings:** none. Two false positives at `:102` and `:206` ("responses", "response") both sit in dropped ranges. 14 ETH words, 5 identifiers.
- **(e) Tests:** none.
- **(f) Writes:** nothing.

---

### `frontend/src/components/LaunchForm.jsx`

**Class: rewrite** → `components/LaunchForm.jsx`. The plan readout goes to the new `PreflightPlan.jsx` and the outcome to the new `LaunchResult.jsx` (spec §3).

- **(a)** 733 lines.
- **(b) Exports.** `export default function LaunchForm({ step, configs, wallets, rows, live, share, reload, reloadHistory, report, onDraft, onSizing, configV2 = null, quoteOptions = null, pairToken, pair, onPairToken, onPairReset, ownsPair = true, nums = {}, variant = 'v1' })` is pons step 5: token fields, the protocol selector, config, dev buy, the logo, Preflight, Arm and the confirm.
  - **Props (`App.jsx:1261-1282`):**
    - kept: `step`, `wallets`, `rows`, `live`, `share`, `reload`, `reloadHistory`, `report`, `onDraft`, `onSizing`, `nums`;
    - cut: `configs`, `configV2`, `quoteOptions`, `pairToken`, `pair`, `onPairToken`, `onPairReset`, `ownsPair`, `variant`;
    - new: `menu`, the `GET /montra/menu` result (quotes × tiers × windows → row ids).
  - **API calls:**
    - `POST /preflight` or `/v2/preflight` with `body()` (`:621`) → `POST /launch/preflight` with the form, which returns a plan with a `planId`;
    - `POST /launch` or `/v2/launch` (`:287`) → `POST /launch {planId, confirm: true}` → a job, then poll `GET /launch/:id`, with `POST /launch/:id/resume`.
  - **Renders today:**
    - the protocol buttons and the lede;
    - the token grid;
    - config, Priced in, Creator tax or DEX, Dev buy;
    - the "config enforces" notices;
    - the pair-short notice;
    - the arm block;
    - the confirm `Modal`.
- **(c) Imports.**
  - Copied: `react`, `../api.js`, `./Step.jsx`, `./Section.jsx`, `./LogoField.jsx`, `./Modal.jsx`, `./Share.jsx` (`pct`).
  - `./quoteAsset.js` (`:12`) → `./stepPlan.js`, `launchGate` only (`shortOfPair` is not copied).
  - **[NOT COPIED]:** `../variant.js` (`:8`), `../pairAssets.js` (`:9`).
- **(d) What to keep from it:**

| Lines | Piece | Use |
| --- | --- | --- |
| 19-45 | `BLANK` | keep `name, symbol, logo, description, twitter, telegram, discord, website`; `farcaster` → `extra` (Montra `Socials` is telegram, twitter, discord, website, extra: docs 851, 1386); `feeWallet` → a `feeRoute` structure; `devBuyEth` → `firstBuy`; drop `creatorTaxBps`, `buybackEnabled` (`:31-44`); add `supply`, `quote`, `tier`, `window` |
| 94, 110-112, 117 | `f`, `busy`, `uploading`, `armed`, `pending` | keep |
| 118-120 | `pendingUnit` | keep, as the quote symbol frozen with the body |
| 122-123 | `set`, `setLogo` | copy |
| 164-171 | `onSizing` effect | keep the shape; payload `{ quote, configId, supply, firstBuy }` for App's share math |
| 183-185 | `onDraft` effect | copy as is |
| 192-195 | `willBuy` | simplify to `Number(rows[w.id]?.buy) > 0` (decision 5) |
| 201-215 | bundle mapping and socials | copy; `roles.bundle` → `'bundle'`; `amountEth` → `amount`; `farcaster` → `extra` |
| 261-270 | `act(name, fn)` | copy |
| 272-294 | the `launch()` / `fire()` freeze pattern (the confirm sends exactly the frozen body, re-locks Arm) | keep; `:287` → `POST /launch {planId, confirm: true}`, then poll the job |
| 314-325 | `draftMissing` + `launchGate` | keep; delete `:322` (`overExempt`) |
| 369-414 | the token grid (`.grid`, `label.half`, `label.wide`, `LogoField`) | keep; `:397-400` Farcaster → "Extra link"; `:407-414` Fee wallet → the fee-route editor (wallet / address / holders / 2-4 way split, `shared/feeRoute.js`) |
| 416-428 | the `<select>` with disabled options | the pattern for the three Market selects (quote, fee tier 1/2/3/5/10%, anti-snipe window), filled from `menu`; an option with no enabled row is disabled |
| 479-490 | `b.forever` "Immutable once launched" hint | the pattern for the fee-route lock warning (a split or HOLDERS locks the fee for good, spec §4) |
| 504-522 | Dev buy field | → "Creator's first buy ({quote})", with the `FIRST_BUY_MAX_SUPPLY_PCT` cap in the hint |
| 545-584 | "What config #N enforces" `notice` | pattern only → "Row #N": quote, fee tier, anti-snipe start and window, launch fee, supply |
| 615-675 | arm block (`arm is-live`, `btn-primary` Preflight, `switch armed`, `danger` fire, gate hint, `.cost` + `share-total`) | keep. `:623` → "Preflight — sends nothing" (spec §4: it signs nothing); `:642` → "Launch + buy" / "(dry run)"; `:659` "dev buy" → "first buy" |
| 680-707 | confirm `Modal` and facts | keep; `:698-700` "Dev buy" → "First buy"; add facts for the row, the predicted token and the cost in HYPE |

  - **Drop:**
    - `:14-17` (`EVM_BLOCK_SECONDS`), `:47-49` (`MAX_EXEMPTIONS`), `:63-91`, `:93`, `:95-109`, `:125-156`;
    - `:217-258` (the v2 and v1 bodies; write the Montra body);
    - `:296-307` (exemptions), `:327-340` (`pairShort`), `:342-357` (protocol selector), `:359-367` (lede: rewrite);
    - `:429-503` (Priced in, Creator tax, DEX), `:525-543` (v1 notice), `:586-613` (pair-short notice);
    - `:708-715` (market cap) and `:717-729` (graduation). Keep `:716`, the `</div>` that closes `modal-facts`.
  - **Banned strings, all inside dropped ranges, so none survive if the drops are applied:**
    - `:82` "pons-v1" (comment);
    - `:95`, `:97`, `:99` "Pons v1" / "pons v1" (comments);
    - `:100-101` `SHOW_PONS_V1`;
    - `:143` "pons v1" (comment);
    - `:345` `SHOW_PONS_V1`;
    - `:352` `pons {p}` (UI text).
    
    29 ETH words and 18 identifiers (`devBuyEth`, `amountEth`, `balanceEth`, `finalEth`, `raisedEth`, `thresholdEth`).
- **(e) Tests:** none.
- **(f) Writes:** nothing itself. The logo is read by LogoField (§3) and sent in the preflight body.

---

### `frontend/src/components/SellPanel.jsx`

**Class: copy and trim (heavy), with additions** → `components/SellPanel.jsx`.

- **(a)** 491 lines.
- **(b) Exports.** `export default function SellPanel({ step, explorer, credential, live, reload, report, onState, variant = 'v1' })` is pons step 6: pick a launched token the bundle holds, preflight, then a floorless sell of 100% from every holder at once.
  - **Props (`App.jsx:1303-1312`):**
    - kept: `step` (`{...step('sell'), last: true}`), `explorer`, `credential` (the API key, which re-triggers the list read), `live`, `reload`, `report`, `onState` (App's `setSellable`, for the sell step's state);
    - cut: `variant`;
    - new: `wallets` (for the per-wallet selection) and `defaultSlippageBps` (from health, `DEFAULT_SLIPPAGE_BPS`).
  - **API calls:**
    - `GET /sellable?variant=` (`:79`) → **no spec route** (decision 7). List this user's launches (`GET /launches`) with the bundle's token balances.
    - `POST /sell/preflight {token, variant}` (`:147`) → none in spec §9: delete.
    - `POST /sell {token, confirm: true, variant}` (`:171`) → `POST /sell { token, walletIds, percent, slippageBps, proceedsTo: 'dev' | 'wallet', confirm: true }` → `{ id }`, then poll `GET /sell/:id`, with a Stop calling `POST /sell/:id/stop`.
  - **Renders:**
    - the lede;
    - a token radio table;
    - the plan notice;
    - the "No slippage floor" notice;
    - the arm block;
    - result stats and a per-wallet results table with explorer links;
    - the confirm `Modal`.
- **(c) Imports.** `react`, `react-icons/lu`, `../api.js`, `./Step.jsx`, `./Section.jsx`, `./Address.jsx` and `./Modal.jsx` are all copied.
- **(d) Edits, bottom-up:**
  - `:474-487`: delete the "No slippage floor" block in the Modal. Add Facts "Minimum: quote × (1 − {slippage}%)" and "Proceeds to: dev wallet / each wallet".
  - `:471`: "sell their entire balance" → `sell {percent}% of their balance`. `:455` and `:460`: "SELL ALL" / "Sell all" → `Sell {percent}%`.
  - `:445-449`: comment, delete.
  - `:438-441`: "The ETH is in the wallets that sold, not the dev wallet" → the proceeds go to the dev wallet unless the toggle kept them in each wallet.
  - `:416`: `r.ethReceived` → `r.received`. `:401`: "ETH received" → `Received ({quoteSymbol})`. `:376-377`: "ETH received", `result.totalEth` → `Received`, `result.totalReceived` (backend field names to match).
  - `:346`, `:337-343` and `:354-360`: labels and titles → `Sell {percent}%`.
  - `:316-324`: delete the Preflight button.
  - Add above `:314`: the percentage input (1-100, default 100), slippage input (bps, default `defaultSlippageBps`), "Proceeds to dev wallet" checkbox (default on), and a per-wallet checklist built from `wallets` with a token balance > 0 (`.wallet-list` table with checkboxes, the pattern of WalletsPanel `:1938-2017`).
  - `:288-312`: delete the "No slippage floor" notice.
  - `:272-286`: delete the plan notice (it came from `/sell/preflight`).
  - `:236` and `:264`: delete the Route column.
  - `:165-183` `fire()`: new body (above). Store the job id, poll every 2-3 s until terminal, then `setResult(job)` and `load()` / `reload()`. Keep `setArmed(false)` (the re-lock).
  - `:145-152` `preflight()`: delete. Also drop `plan`/`setPlan` (`:65`, `:123`, `:149`) and the `plan ? …` branch at `:161` → `count: selectedWalletIds.size`.
  - `:93-94`, `:98`: drop the variant comment and the `variant` dependency.
  - `:76-79`: the new candidate read (decision 7), no variant.
  - `:59`: drop `variant = 'v1'`.
  - `:43-49`: delete `routeLabel` (v1 pool / bonding curve).
  - `:33`: comment "Fills are ETH per token" → "quote per token". `:26`: comment "ETH" → "quote"; `balanceEth` → `balanceHype`.
  - `:9-24`: rewrite the doc comment: select wallets and a percentage, a minimum on every sell, one at a time per wallet, proceeds to dev by default (spec §6). Keep the provenance rule from `:21-23`.
  - **Banned strings:** none. 6 ETH words, 3 identifiers.
- **(e) Tests:** none.
- **(f) Writes:** nothing.

---

### `frontend/src/components/fundShortfall.js`

**Class: copy and trim** → `components/fundShortfall.js`.

- **(a)** 239 lines.
- **(b) Exports, after the trim:** `export function fundShortfall(bundle = [], rows = {}, { balanceKey = 'balanceHype', fundKey = 'fund' } = {})` → `{ rows: [{walletId, address, need, have, short, state: 'funded'|'partial'|'waiting'|'unread'}], targets, funded, short, unread, needTotal, haveTotal, shortTotal }`. It works out each bundle wallet's `max(0, need − have)` as scaled integers. An unread balance is reported, and never counted as zero.
  - **Removed:** `WRITE_PLACES` (`:62`) and `topUpPlan(bundle, rows, {targetFund, places})` (`:185`).
- **(c) Imports:** `./pairBalance.js` (`:52`) → `./decimal.js` (`toUnits`, `fromUnits`).
- **(d) Edits, bottom-up:**
  - Delete `:164-239` (`topUpPlan`, decision 2).
  - `:119`: `toUnits(w?.balanceEth)` → `toUnits(w?.[balanceKey])`.
  - `:111-112` → `const target = rows?.[id]?.[fundKey];`.
  - `:100`: the signature above.
  - `:94`: `balanceEth` → `balanceHype`. `:96`: the param type → `{balanceKey?: string, fundKey?: string}`.
  - `:86-89`: delete the `targetFund` paragraph.
  - Delete `:54-80` (`PLACES`, `WRITE_PLACES`, `ceilTo`).
  - `:52`: the import path.
  - `:1-50`: replace with a short header: "What each bundle wallet still lacks against its Fund target: the read-only preview for the fund job's 'top up to' mode. Scaled integers; an unread balance is not zero. Pure." The ETH words at `:21`, `:68` and `:73` go with the deleted text.
- **(e) Test:** `fundShortfall.test.js`, 229 lines, 16 cases.
  - **Edits:**
    - `:4` → `import { fundShortfall } from './fundShortfall.js';`.
    - `:9`: `balanceEth` → `balanceHype`, twice.
    - Delete `:60` (the `topUpPlan` assert inside "compared as scaled integers…").
    - Delete `:83-88` (the `topUpPlan` half of "an UNREAD balance is not zero-held…").
  - **Delete 12 cases (`:91-229`):**
    - "the written figure rounds UP…" (`:93`);
    - "rounding up is never more than one unit…" (`:101`);
    - "a shortfall that fits exactly in six places…" (`:110`);
    - "every figure comes from the column AS IT STANDS…" (`:117`);
    - "the BEFORE total is the pre-write column…" (`:133`);
    - "applying the patches one at a time…" (`:144`);
    - "re-planning with nextTarget…" (`:161`);
    - "without the remembered target a second pass would UNDER-fund…" (`:176`);
    - "a target the operator has since retyped…" (`:191`);
    - "once the remainder has landed…" (`:201`);
    - "a wallet drained since…" (`:214`);
    - "an empty bundle plans nothing…" (`:223`).
  - **4 kept:** `:14`, `:38`, `:63`, `:71`. Add one case for `balanceKey: 'quoteBalance', fundKey: 'fundQuote'`.
- **(f) Writes:** nothing (pure).

---

### `frontend/src/components/pacedFunding.js`

**Class: drop** (decision 1).

- **(a)** 88 lines.
- **(b) Exports:**
  - `PACE_MIN_MS = 8000` and `PACE_MAX_MS = 9000`;
  - `pacedDelayMs(min, max, random)`: a uniform integer delay;
  - `runPacedFunding({ targets, dispersers, post, wait, report, stopped })`: the browser loop posting `/fund` one wallet at a time through a disperser.
- **(c) Imports:** none.
- **(d)** Not copied. Spec §7's `send/scheduler.js` takes over its pacing, and `jobs/fund.js` its "never double-send", with a ledger instead of a single post.
- **(e) Test:** `pacedFunding.test.js`, 187 lines, 11 cases, **all dropped**. Three assert disperser or `variant: 'v1'` behaviour directly (`:57`, `:81`, `:176`); the other eight test the browser loop and its 8-9 s pacing, which the server job replaces.
- **(f) Writes:** nothing.

---

### `frontend/src/components/autoFill.js`

**Class: copy and trim** → `components/autoFill.js`.

- **(a)** 302 lines.
- **(b) Exports, after the trim:**
  - `export function splitTotal(count, total, { places = 6, random = Math.random } = {})` → `number[]`: a ±30% jittered split whose sum is exactly `total`, with the drift put on the last wallet.
  - `export function fillAction({ symbol = 'HYPE', bundleCount = 0, totalBuy = '' } = {})` → `{ basis: 'total', unit, enabled, why, label }`: whether "Distribute across N wallets" can run, and why not.
  - **Removed:** `FILL_BASES` (`:55`), `heldPairFill` (`:222`), `pairedFunds` (`:269`), `pairedReserveEth` (`:300`).
- **(c) Imports:** `./pairBalance.js` (`:18`) is only needed by `heldPairFill`; delete it.
- **(d) Edits, bottom-up:**
  - Delete `:175-302` (`heldPairFill`, `pairedFunds`, `pairedReserveEth`).
  - `:158-161` (the `splitTotal` doc): "on a paired launch … PAIR TOKEN'S OWN decimals" → "on an ERC-20 quote, the smaller of six and that token's decimals".
  - Delete `:98-142` (the `heldPair`, `held` and `eth` branches).
  - `:86-91` → `const mode = 'total'; const unit = symbol;`.
  - `:74-85`: the signature above.
  - `:57-73` (JSDoc): keep `symbol`, `bundleCount`, `totalBuy`.
  - Delete `:20-55` (the four-bases essay and `FILL_BASES`).
  - Delete `:16-18` (the import).
  - `:1-14`: header → "AUTO-FILL: a typed total becomes one Buy amount per bundle wallet. Pure; writes nothing."
  - **Size:** 31 ETH words and 23 identifiers; after the trim, only the `symbol` default is left to change.
- **(e) Test:** `autoFill.test.js`, 396 lines, 35 cases.
  - **Edits:**
    - `:4-11` → `import { splitTotal, fillAction } from './autoFill.js';`; delete `:12-14` (the `toUnits` import).
    - `:89`: rename to "…a 2-decimal quote token gets 2-decimal amounts".
    - `:163-169`: rewrite as "the unit is the quote symbol, HYPE by default". Assert `.unit === 'HYPE'`, then `'MONTRA'` with `symbol: 'MONTRA'`, and `.basis === 'total'`.
    - `:177-190`: replace `...paired, basis: 'pair'` with `symbol: 'MONTRA', bundleCount: 25`; `/31 wallets/` → `/25 wallets/`; `NVDA` → `MONTRA`.
    - `:220-226`: drop the basis loop, keeping one call `fillAction({ bundleCount: 0, totalBuy: '12' })`.
    - `:228-231`: drop `paired: false`.
  - **Delete 25 cases:**
    - `:101-153`, 6 cases: "the paired reserve is…" `:102`, "fund is the swap's ETH plus the reserve…" `:111`, "a wallet already holding the pair token…" `:124`, "a wallet with no price gets NO fund figure…" `:133`, "an unparseable price…" `:145`, "an absent plan…" `:151`;
    - the `:155-161` comment and `const paired`;
    - "an unknown basis on a paired launch…" `:171`;
    - "the ETH basis arms only…" `:192`;
    - "the held basis is dead…" `:209`;
    - "every basis is one FILL_BASES knows" `:233`;
    - `:239-396`: 10 `heldPairFill` cases (`:247`, `:269`, `:288`, `:298`, `:308`, `:317`, `:325`, `:335`, `:344`, `:353`) and 5 heldPair-basis cases (`:358`, `:374`, `:382`, `:386`, `:392`).
  - **10 kept:** `:44`, `:56`, `:68`, `:84`, `:89`, `:97`, `:163`, `:177`, `:220`, `:228`. The `splitTotal` byte-identity oracle (`:33-41`, `:44`) is kept unchanged.
- **(f) Writes:** nothing (pure).

---

### `frontend/src/components/pairBalance.js`

**Class: copy and trim** → `components/decimal.js` (renamed). If `shared/units.js` ends up exporting equivalent `toUnits` and `fromUnits`, import those instead and drop this file.

- **(a)** 157 lines.
- **(b) Exports, after the trim:**
  - `export function toUnits(value, places = 18)` → `bigint | null`: a plain decimal string as a scaled BigInt. Exponents, signs and separators give `null`, which means "unknown", never 0.
  - `export function fromUnits(raw, places = 18)` → `string`: the exact inverse, trailing zeros dropped.
  - **Removed:** `pairStatus` (`:69`), `pairShortfall` (`:82`), `recoverTargets` (`:109`), `balanceFill` (`:141`).
- **(c) Imports:** none.
- **(d) Edits:**
  - Delete `:56-157`. `:56-87` is the template for the quote-balance column (decision 3).
  - `:1-18`: header → "Decimal strings ↔ scaled BigInts, so an amount typed by hand and a balance formatted from wei are compared as integers. Pure."
  - Keep `:20-54` as is.
  - The ETH words at `:3` and `:8` are in the deleted header.
- **(e) Test:** `pairBalance.test.js` → `decimal.test.js`, 160 lines, 16 cases.
  - **Edit:** `:4` → `import { toUnits, fromUnits } from './decimal.js';`.
  - **Keep 3:** `:8`, `:15`, `:23`.
  - **Delete 13 (`:29-160`):**
    - `pairStatus` / `pairShortfall`: `:31`, `:37`, `:45`, `:52`, `:60`;
    - `balanceFill`: `:81`, `:93`, `:104`, `:110`;
    - `recoverTargets`: `:117`, `:132`, `:147`, `:157`.
- **(f) Writes:** nothing (pure).

---

### `frontend/src/components/quoteAsset.js`

**Class: copy and trim** → `components/stepPlan.js` (renamed; decision 4).

- **(a)** 648 lines.
- **(b) Exports, after the trim:**
  - `export const ALL_STEPS = ['dev', 'wallets', 'fund', 'launch', 'sell']`: the stations, in order.
  - `export function stepOrder()` → `string[]`, a copy of `ALL_STEPS`. Kept so App's call sites don't change.
  - `export function stepNeed(key, f = {})` → `string | null`: one precondition line per station, or null when there is nothing to require. Facts read: `nums`, `hasDev`, `bundleCount`, `fundTargets`, `buyTargets`, `draftMissing`, `launched`, `sellCount`.
  - `export function listOf(xs)` → `string`: "a, b and c".
  - `export function fundGate({ targets = 0, nums } = {})` → `{ enabled, why }`.
  - `export function launchGate({ draftMissing = [], uploading = false, live = false, armed = false } = {})` → `{ preflight: {enabled, why}, fire: {enabled, why} }`.
  - **Removed:** `pairHoldings`, `shortOfPair`, `pairChangeImpact`, `strandedRecord`, `strandingCleared`, `ethShortfall`, `swapGate`, `recoverGate`, `swapPricingKey`.
- **(c) Imports:** `./pairBalance.js` (`:28`); delete it.
- **(d) Edits, bottom-up:**
  - Delete `:620-648` (`swapPricingKey`).
  - `:608-609`: delete the `overExempt` branch. `:595`: delete `overExempt = 0,`. `:584-585`: drop "nor the exemption cap" from the doc.
  - Delete `:376-578` (`ethShortfall`, `swapGate`, `refusals`, `recoverGate`, `sellRefusals`).
  - `fundGate`:
    - delete `:368-372` (the disperser refusal);
    - `:362` → `export function fundGate({ targets = 0, nums } = {}) {`;
    - delete `:357-358` (the JSDoc params);
    - `:349-353`: drop "amounts typed but no disperser deployed".
  - `stepNeed`:
    - `:322-326`: delete (paired shortfall).
    - Delete `:278-311` (`swap`).
    - `:272-275` → `return 'Sends HYPE from the dev wallet to each bundle wallet, using the Fund column above.';`.
    - Delete `:270-271` (`needsDisperser`).
    - `:259-263` → `return 'Sized here: the Buy column is what each wallet spends, the Fund column is the HYPE it needs to spend it.';`.
    - Delete `:250-254` (`disperser`).
    - `:243-247` → `return 'Needs nothing first. It signs the launch and pays every HYPE cost — the launch fee, the first buy, the funding run and the gas.';`.
    - Delete `:232-239` (`quote`).
    - Delete `:229-230` (`sym`, `paired`).
  - Delete `:77-204` (`pairHoldings` through `strandingCleared`).
  - Delete `:58-61` (the `@param` lines; keep `:62-63`, `@returns` and `*/`). `:64-75` → `export function stepOrder() { return ALL_STEPS.slice(); }`.
  - `:48`: the new `ALL_STEPS`. `:30-47`: replace the essay with one line.
  - Delete `:28`. `:1-26`: header → "The order of work as data: the stations, what each needs, and whether the fund and launch buttons can run. Pure."
  - **Size:** 42 ETH words, 14 identifiers, almost all in deleted code; the kept text is changed above. If ERC-20-quote copy is wanted in `stepNeed` (for example "Fund also sends {quote}"), it is new text.
- **(e) Test:** `quoteAsset.test.js` → `stepPlan.test.js`, 760 lines, 60 cases.
  - **Edits:**
    - `:4-20` → `import { ALL_STEPS, stepOrder, stepNeed, fundGate, launchGate, listOf } from './stepPlan.js';`.
    - Delete `:22-24` (`NATIVE`, `NVDA`, `SPCX`).
    - `:26-33` → `const NUMS = { dev: 1, wallets: 2, fund: 3, launch: 4, sell: 5 };`.
  - **Keep and edit 16:**

| Line | Case | Edit |
| --- | --- | --- |
| `:47` | "a launcher without a quote asset…" | rename to "the plan is dev → wallets → fund → launch → sell" and assert `stepOrder()` deep-equals that list |
| `:58` | "every conditional key…" | call `stepOrder()` |
| `:196` | "every station … states a precondition" | `nums: NUMS`; drop `paired` and `pairSymbol`; loop `stepOrder()` |
| `:215` | "a blocked step names the step…" | keep `:216-218` with `NUMS`, expecting `/step 1/` for wallets and `/step 2/` for fund; delete `:219-224` |
| `:227` | "the fund step distinguishes…" | `NUMS` |
| `:235` | (paired dev) | keep only `:237` and `:241`; rename "the dev step says what it pays for, and stops asking once it exists" |
| `:273` | "a launch that has already run…" | drop `paired`, `pairSymbol`, `shortOfPair`; delete `:278` |
| `:281` | "a native launch never mentions…" | drop `paired`; `stepOrder()`; regex → `/\bETH\b\|disperser\|swap/i` ("no station mentions ETH, a disperser or a swap") |
| `:300` | "the funding run is dead without amounts…" | `NUMS`, `/step 2/` |
| `:313` | "v2 funds without a disperser…" | rename "funding is enabled on amounts alone"; drop `needsDisperser` and `dispersers` |
| `:326` | "preflight ignores the arm switch and the exemption cap…" | rename "preflight ignores the arm switch; the launch does not"; drop `overExempt`; `:331` → `assert.match(gate.fire.why, /Arm/)` |
| `:334` | "an unarmed live launch says so…" | drop `overExempt: 0`; rename "an unarmed live launch says so" |
| `:340`, `:344`, `:351`, `:357` | dry run, missing fields, upload, `listOf` | unchanged |

  - **Delete 44:**
    - `:37` (quote first);
    - `:53` (disperser station);
    - `:64-192`, 11 cases: `:66`, `:78`, `:86`, `:103`, `:108`, `:116`, `:129`, `:141`, `:154`, `:172`, `:182`;
    - `:244` (swap station when short);
    - `:260` (fields outrank the pair shortfall);
    - `:306` (v1 needs a disperser);
    - `:319` (v1 with a disperser);
    - `:364-760`, 27 cases:
      - swap station: `:370`, `:378`, `:389`, `:395`, `:414`, `:428`, `:441`, `:455`, `:476`;
      - `ethShortfall`: `:494`, `:514`, `:524`, `:538`, `:545`, `:555`, `:564`;
      - `swapGate`: `:580`, `:598`, `:610`, `:622`, `:635`, `:650`, `:664`, `:688`;
      - `recoverGate`: `:707`;
      - `swapPricingKey`: `:731`, `:747`.
- **(f) Writes:** nothing (pure).

## 5. `shared/`, root files and deploy

### 5.1 `shared/`: the conventions

`shared/` holds pure code that both halves run: spec §3 lists `inputLimits.js`, `feeRoute.js`, `units.js` and `supplyShare.js`. All four are new. The rules come from pons's `shared/bundleShare.js:3-15` and `frontend/vite.config.js:5-31`:

1. **CommonJS, assigned once.**
   - Each file starts `'use strict';` and ends `module.exports = { … };`.
   - The backend requires it directly. From `backend/src/<dir>/x.js` that is `require('../../../shared/units')`; pons does the same at `bundle/prepare.js:18`.
   - Never write `exports = …`: the browser wrapper declares `exports` as a `const`.
2. **No imports of any kind.** No `require`, no `import`, no `ethers`, no Node built-ins (`Buffer`, `process`, `crypto`).
   - In dev, Vite serves source untouched. The `shared-commonjs` plugin only wraps the file as `const module = { exports: {} }; const exports = module.exports; <file>; export default module.exports;`, so `require` is undefined in the browser.
   - `BigInt`, `Number`, `String` and `Math` are fine. That is why pons parses decimals by hand (`parseAmount`) instead of using `ethers.parseUnits`.
3. **The browser imports the default export only**, then destructures: `import units from '../../../shared/units.js'; const { parseAmount } = units;`. Named ESM imports (`import { parseAmount } from …`) work in a production build but **fail under `npm run dev`**. pons does it this way at `App.jsx:11`.
4. **What keeps it CommonJS for Node:** `shared/` has no `package.json`, so Node takes its module type from the root `package.json`. **The root must not set `"type": "module"`.** `frontend/package.json`'s `"type": "module"` does not reach `shared/`.
5. **What lets Vite serve it:** Vite's dev server serves files outside `frontend/` only within `server.fs.allow`. That defaults to the workspace root Vite detects from the root `package.json` `workspaces`. **Keep the root workspaces**, or `../shared/*.js` is refused in dev.
6. **Tests:** `shared/*.test.js` use `node:test` and `require('./x')`. They run **with the backend suite** (`"../shared/*.test.js"`, §6), never the frontend's, and the console never imports them.

**What to lift from `shared/bundleShare.js`** (771 lines; the file is **not copied**, because spec §3's `supplyShare.js` replaces its pricing):

| Lines | Code | Destination |
| --- | --- | --- |
| 46 | `const BPS = 10_000n;` | `shared/units.js` |
| 60-76 | `parseAmount(value, decimals = 18) => bigint` (decimal-string arithmetic, `''`/`'.'`/negative → `0n`). Reword the comment at 49-59, which mentions ETH, v2 and USDG. | `shared/units.js` |
| 84-92 | `formatUnitsStr(amount, decimals = 18, places = 6) => string` | `shared/units.js` |
| 100-108 | `toBig(value) => bigint` (never throws) | `shared/units.js` |
| 359-367 | `bpsOf(amount, supply) => number` (bps of supply to two decimals, scaled in BigInt) | `shared/units.js` |

Do not lift `parseEthToWei` (78-81) or `formatWei` (94-97); call `parseAmount(v, 18)` and `formatUnitsStr(v, 18)` instead. The test to lift is `bundleShare.test.js:48-57`, "ETH is parsed as decimal string arithmetic…", rewritten as `shared/units.test.js` "amounts are parsed as decimal string arithmetic, not through a double", with `parseAmount(x, 18)` in place of `parseEthToWei(x)`. Not copied:

- `bundleShare.test.js` (the other 19 cases);
- `bundleShare.erc20.test.js` (6);
- `bundleShare.pair.test.js` (8).

If `shared/units.js` exports `toUnits`/`fromUnits` equivalents, §4's `components/decimal.js` can import those instead.

### 5.2 Root `package.json`

- **(a)** 36 lines. **Class: copy and edit.**
- **(d)** Banned hits:
  - line 2, the name;
  - line 5, the description (ponsfamily.com, Robinhood Chain).

  Drop these scripts (23-28): `v2:watch`, `latency`, `burst`, `pairs`, `inclusion` and `wallets`. Add `check:live`. Never add `"type"` (§5.1 rule 4). The new file:

```json
{
  "name": "montra-launcher",
  "version": "0.1.0",
  "private": true,
  "description": "Launch a token on Montra (Elysium, gas in HYPE) with the creator's first buy, then paced wallet buys, funding, selling and the sweep.",
  "workspaces": [
    "backend",
    "frontend"
  ],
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
    "check:live": "npm run check:live --workspace backend --"
  },
  "engines": {
    "node": ">=20"
  },
  "devDependencies": {
    "concurrently": "^9.1.2"
  }
}
```

- **Workspaces:** `backend` is a CommonJS Express app, and `frontend` is ESM, React 19 and Vite 8. `shared/` is **not** a workspace (§5.1). Don't copy `package-lock.json`: it carries the dApp's dependencies. Run `npm install` fresh.

### 5.3 `ecosystem.config.js`

- **(a)** 21 lines. **Class: copy and edit.**
- **(d)** Line 6, `name: 'pons-launcher'` → `name: 'montra-launcher'` (banned). Everything else is generic and stays: `script: 'server.js'`, `cwd: backend`, `instances: 1`, `exec_mode: 'fork'`, and the "never cluster: two processes would assign the same nonces" comment (10-11, spec §3), plus `autorestart`, `max_memory_restart: '400M'`, `NODE_ENV=production` and `time: true`.
- **(f) Writes:** `logs/out.log` and `logs/err.log` (16-17), covered by `logs/` in `.gitignore`.

### 5.4 `.gitignore`

pons's `.gitignore` (11 lines) is **not copied**. `D:\projects\montra-launcher\.gitignore` already has `node_modules/`, `.env`, `*.keystore.json`, `data/`, `dist/`, `logs/`, `.superpowers/` and `.playwright-mcp/`. That covers every path in §1.4 and §5.3, and `frontend/dist/`. pons's extra entry, `verify-bongocat.standard.json`, has no meaning here.

### 5.5 `deploy/nginx.conf`

- **(a)** 57 lines. **Class: copy and edit.**
- **Generic, kept verbatim:**
  - 2-23: why nginx is the boundary; the htpasswd and certbot steps; the HTTP → HTTPS redirect; TLS with the placeholder host `launcher.example.com`, as spec §13 asks.
  - 25-34: `auth_basic_user_file`, the optional IP allowlist, and the `X-Frame-Options`, `X-Content-Type-Options` and `Referrer-Policy` headers.
  - 39-46: `location /` → `proxy_pass http://127.0.0.1:3100`, HTTP/1.1, and the Host, X-Real-IP, X-Forwarded-For and X-Forwarded-Proto headers.
  - 55-57: `proxy_read_timeout 180s;` and the closing braces.
- **(d) Edits:**
  - **Line 1:** `# pons-launcher — reverse proxy.` → `# montra-launcher — reverse proxy.` (banned).
  - **Line 24:** `auth_basic "pons-launcher";` → `auth_basic "montra-launcher";` (banned).
  - **Lines 35-37:** replace with:
    ```nginx
        # The logo rides in the launch preflight body as a data URL: Montra's 2 MB image
        # cap is about 2.7 MB in base64. Keep this at or above express.json's limit in
        # backend/server.js (4mb).
        client_max_body_size 4m;
    ```
    That fixes the banned hit at 35 ("pons' IPFS worker").
  - **Lines 47-54:** replace the comment (a bundle broadcast in the request, `GATEWAY_TIMEOUT_MS`, Relay) with: `# Launch, fund, sweep and sell run as server-held jobs the console polls, so no request waits on a send. 180 s is headroom for a slow preflight (metadata upload plus simulations).`
- **`deploy/nginx-rhbond.conf`** (337 lines) is **not copied**. It has 31 `rhbond` hits, its dApp host blocks are a later phase, and its console part duplicates this file. Spec §3 puts `ecosystem.config.js` under `deploy/`, but pons keeps it at the root (pm2's default). Keep it at the root, or update the `cwd` path if you move it.

### 5.6 `backend/.env.example`

- **(a)** 290 lines. **Class: rewrite.**
- **Surviving keys and comment blocks:**

| Key | Line | What changes |
| --- | --- | --- |
| `DRY_RUN` | 6 | the comment at 5 stays |
| `PORT` | 8 | |
| `HOST` | 10 | the comment at 9 stays |
| `KEYSTORE_PASSPHRASE` | 40 | the comments at 37-39 stay |
| `ARCHIVE_MAX` | 50 | keep 42-44; cut 46-49 (V4 and tabs) |
| `API_KEY` | 54 | the comments at 52-53 stay |
| `ADMIN_USERS` | 67 | the comments at 56-66 stay |

- **Renamed:**
  - `RPC_URL` (13) → `SEND_RPC_URL`, plus `READ_RPC_URL`;
  - `CHAIN_ID=4663` (14) → `99901`;
  - `EXPLORER_URL` (15) keeps its key, with a blank value;
  - `FACTORY_ADDRESS` (21) → `MONTRA_REGISTRY`;
  - `PONS_IPFS_UPLOAD_URL` (31) → `MONTRA_API_URL`.
- **Dropped:**
  - `SWAP_ROUTER`, `IPFS_GATEWAY_URL` and `PONS_IPFS_ORIGIN`;
  - the six `RELAY_*` keys and `GATEWAY_TIMEOUT_MS`;
  - `GAS_BUFFER_ETH`, the five `V3_KEEP_BACK_*` keys and `BUY_GAS_LIMIT`;
  - `LAUNCH_ON_FRESH_SECOND*` and `SEASONED_MIN_HOURS`;
  - `DAPP_HOST` and every `TP_*` key (158-290).

  Every banned hit (1, 2, 12-15, 17, 18, 28, 31, 35, 92, 158, 166, 168, 225, 228 and 262) goes with these.
- **The new file:**

```dotenv
# ── montra-launcher ──────────────────────────────────────────────────────────
# Launch a token on Montra (Elysium, chain 99901, gas in HYPE) with the creator's
# first buy inside the launch, then paced buys from the bundle wallets.
# Defaults are SAFE: DRY_RUN=true simulates everything and broadcasts nothing.

# Nothing is broadcast while this is true. Flip to false only when you mean it.
DRY_RUN=true

PORT=3100
# Bind address. Keep 127.0.0.1 in production and let nginx be the only way in.
HOST=127.0.0.1

# ── Chain (Elysium) ──────────────────────────────────────────────────────────
# Checked against the RPC at boot.
CHAIN_ID=99901
# The only send path. It carries only Montra's own transactions (docs 2140-2303).
SEND_RPC_URL=https://rpc.montramarkets.xyz
# Optional separate read endpoint. Blank = SEND_RPC_URL.
READ_RPC_URL=
# Montra's docs name no Elysium explorer. Blank = no explorer links in the console.
EXPLORER_URL=

# ── Montra ───────────────────────────────────────────────────────────────────
# Metadata upload (logo, then document). No key; 20 images and 30 documents an hour.
MONTRA_API_URL=https://api.montramarkets.xyz
# The live address book: factory, lens, router, pool manager, quote registry, hooks.
MONTRA_REGISTRY=0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7

# ── Keys ─────────────────────────────────────────────────────────────────────
# Encrypts the wallet keystore at rest (AES-256-GCM, scrypt-derived). REQUIRED
# when DRY_RUN=false. Lose this and the stored keys are unrecoverable.
KEYSTORE_PASSPHRASE=

# How many DELETED wallets the recovery archive keeps, per user. Past this, the
# oldest deleted key is DESTROYED to make room — permanently, and recoverable
# only from a backup file already downloaded.
ARCHIVE_MAX=100

# Required on every mutating API route. Blank = open (dev only). SET THIS in
# production — the box is internet-reachable.
API_KEY=

# ── Admin ────────────────────────────────────────────────────────────────────
# Users who may read OTHER users' activity logs (read-only, that log only —
# wallets, keys and launch history stay isolated with no exception). Comma-
# separated ids, as printed by `npm run user:list`. Blank — the default — means
# nobody is an admin and every log is private.
#
# This is the only way to grant it. No API route sets it, deliberately: an
# admin bit that could be set over the API would be reachable with a stolen
# key. Changing it needs shell access and a restart.
#
# Every log an admin opens is written into THAT ADMIN's own activity log.
ADMIN_USERS=

# ── Launch and sends ─────────────────────────────────────────────────────────
# Bundle wallets per user.
MAX_WALLETS=25
# Console cap on the creator's first buy, as a % of supply (the contract has none).
FIRST_BUY_MAX_SUPPLY_PCT=10
# Slippage for wallet buys and sells, in basis points.
DEFAULT_SLIPPAGE_BPS=100
# Scheduler pacing for every send from this process (Montra allows 20 a minute
# per connection).
SEND_PER_MIN=18
SEND_GAP_MS=3100
```

## 6. Test commands

| Suite | Run from | Command | Same as |
| --- | --- | --- | --- |
| Backend and `shared/` | `backend/` | `node --test "src/**/*.test.js" "../shared/*.test.js"` | `npm test --workspace backend` |
| Frontend (pure `.js` helpers only; no `.jsx` has tests) | `frontend/` | `node --test "src/**/*.test.js"` | `npm test --workspace frontend` |
| Both | repo root | `npm test` | backend, then frontend |
| One file | the workspace | e.g. `node --test src/wallets/keystore.test.js` | |

- **Node expands the quoted globs itself.** That needs Node 21 or later; this box has Node 24.18.0. pons used the same two commands, plus `scripts/lib` globs for the tp dApp, which are dropped (`backend/package.json:11`, `frontend/package.json:10`).
- **Unmatched globs are skipped silently,** and a run where every glob matches nothing exits 0 with `ℹ tests 0`. This was checked on Node 24.18.0. A typo in a glob therefore passes vacuously: check the `ℹ tests N` line against the counts below.
- **Each test file runs in its own process,** so the `process.env.*_PATH` assignments at the top of a test file never leak into another. Every ported backend test points `KEYSTORE_PATH`, `HISTORY_PATH` and/or `USERS_PATH` at an `os.tmpdir()` directory before it first requires `config`. None writes under `backend/data/`.
- **The suites need no RPC.** Run them with `DRY_RUN=true` and `ARCHIVE_MAX` unset (`archive.test.js:315` asserts 100).

**Ported test files and their case counts** (from `^test(`):

| Suite | File | Cases |
| --- | --- | ---: |
| Backend | `keystore.test` | 15 |
| | `keystore.atomic.test` | 1 |
| | `keystore.roles.test` | 2 (+1 new) |
| | `archive.test` | 15 |
| | `users.test` | 14 |
| | `auth.test` | 6 |
| | `activity.test` | 7 |
| | `history.test` | 1 |
| | `wallets.archive.test` | 4 |
| | `wallets.backup.test` | 11 |
| | `activity.admin.test` | 18 |
| | `montra/errors.test` | 4 |
| | **Backend total** | **98 in 12 files** |
| Frontend | `backupScope.test` | 13 |
| | `xlsx.test` | 5 |
| | `fundShortfall.test` | 4 (+1 new) |
| | `autoFill.test` | 10 |
| | `decimal.test` | 3 |
| | `stepPlan.test` | 16 (+ new `resolveSteps` cases) |
| | **Frontend total** | **51 in 6 files** |

**New tests spec §12 requires** that nothing here provides:

- the rebrand test (§1.1);
- the DRY_RUN guard;
- one test per new unit;
- the new `routes/wallets.test.js` (§2.9(e));
- `send/receipts.test.js` (§2.11).

## 7. Checklist, one row per file

Source paths are relative to `D:\projects\pons-launcher`, and destinations to `D:\projects\montra-launcher`. "same" means the same relative path. Line numbers are pons-launcher's at `661bf99`.

| Source (lines) | Destination | Class | Edits in one line |
| --- | --- | --- | --- |
| `backend/src/wallets/keystore.js` (860) | same | copy and trim | 103-176 → `ROLES = new Set(['dev','bundle'])`; 177-203 → `SINGLETON_ROLES = new Set(['dev'])`; delete 417 (Robinhood JSDoc); 532 `[montra-launcher]`; 702-709 comment; optional comment refresh (§2.1) |
| `backend/src/wallets/keystore.test.js` (169, 15) | same | copy and edit | L10 `montra-keystore-`; 15 kept |
| `backend/src/wallets/keystore.atomic.test.js` (65, 1) | same | copy as is | none |
| `backend/src/wallets/keystore.roles.test.js` (52, 4) | same | copy and trim | header 3-7; L28 roles → `['dev','bundle']`; delete 34-40 and 48-52; add "a dropped role is not a role"; 2 kept + 1 new |
| `backend/src/wallets/archive.test.js` (437, 15) | same | copy and edit | L24 `montra-archive-`; L196 comment; 15 kept; run with `ARCHIVE_MAX` unset |
| `backend/scripts/archive.js` (225) | same | copy and edit | L184 `[montra-launcher]`; drop the deploy-contract.js mentions at 76 and 88-89 |
| `backend/src/users/users.js` (230) | same | copy as is | none (config `usersPath`, `adminUsers`) |
| `backend/src/users/users.test.js` (211, 14) | same | copy and edit | L10 `montra-users-`; 14 kept |
| `backend/scripts/user.js` (51) | same | copy as is | none |
| `backend/src/middleware/auth.js` (60) | same | copy as is | none (config `apiKey`) |
| `backend/src/middleware/auth.test.js` (72, 6) | same | copy and edit | L9 `montra-auth-`; 6 kept |
| `backend/src/store/activity.js` (205) | same | copy and edit | L193 sent = hash or hype/quote/token leg hash; L102 `[montra-launcher]`; L90 kinds (+launch, −deploy); header 6-8 |
| `backend/src/store/activity.test.js` (85, 7) | same | copy and edit | L9 `montra-activity-`; L81 `eth:` → `hype:`; 7 kept |
| `backend/src/store/history.js` (86) | same | copy and trim | entry 39-59 → the Montra record (§1.5.4); drop protocol, curve, launchConfigId, dexId, pairToken, devBuyEth, creatorTaxBps, totalBuyEth, sameBlock |
| `backend/src/store/history.test.js` (47, 1) | same | copy and trim | L9 `montra-history-`; fixture 15-32 new shape; L45 `result.token`; L46 `walletBuyTotal`; 1 kept |
| `backend/src/routes/wallets.js` (1,027) | same | copy and trim | keep K1-K9 (§2.9); delete 111-155, 193-253, 431-908, 910-1000; imports → 7 lines (+`../wallets/balances`); 38-73 → `assertRole` + `assertBundleRoom(config.maxWallets)`; `GET /wallets` body on `balances()`; backup without variant; L311, L393 `[montra-launcher]` |
| `backend/src/routes/wallets.archive.test.js` (161, 4) | same | copy and edit | L27 `montra-archive-routes-`; 4 kept |
| `backend/src/routes/wallets.backup.test.js` (323, 14) | same | copy and trim | add `USERS_PATH`; seed 93-102 deleted; drop `variant: 'v1'` ×9; edit cases at 131, 220, 273, 306; delete 152-167, 169-182, 243-253; 11 kept |
| `backend/src/routes/activity.admin.test.js` (257, 18) | same | copy and edit | L17 `montra-activity-admin-`; needs a sync `/api/health` on `app` and a requirable `server.js`; 18 kept |
| `backend/src/routes/wallets.test.js` (228, 5) | (new file of the same name) | not copied | all claim-seasoned (v4); write new cases for `MAX_WALLETS`, `assertRole`, the dev singleton and no keys in `GET /wallets` |
| `backend/src/routes/wallets.pairColumn.test.js` (138, 5), `wallets.quotePacing.test.js` (80, 4) | none | not copied | pairs, Relay |
| `backend/src/evm/errors.js` (42) | `backend/src/montra/errors.js` | copy as is, then extend | keep `rpcMessage`; add `montraRefusal` (`data.montra`, `retryAfter`, `next`, `need`) and revert-selector decoding (new code) |
| `backend/src/evm/errors.test.js` (40, 4) | `backend/src/montra/errors.test.js` | copy as is | 4 kept; add `montraRefusal` cases |
| `backend/src/evm/receipt.js` (51) | `backend/src/send/receipts.js` | rewrite | batched (≤ 50 calls, 750 ms); keep the guard 27-32 and the blip/null pattern 38-48 |
| `backend/src/evm/receipt.test.js` (43, 3) | `backend/src/send/receipts.test.js` | rewrite | same three intents (L8, L24, L37) |
| `backend/server.js` (185) | same | copy and trim | delete 8, 13-42, 54-57, 86-88, 92-99, 134-160; 47 → `4mb`; health 60-84 renamed + registry + `snapshot()`, sync on `app`; mount montra/transfer/sell; 120-132 → chain-id + registry boot check; job reconcile; prefixes 69, 111, 163-166, 171, 180 |
| `backend/src/config.js` (451) | same | rewrite (lift) | lift 1-26, 177-180, 189, 192, 194, 207-210, 435-451; defaults chain 99901, explorer `''`, registry; add `maxWallets`, `montraRegistry`, `defaultSlippageBps` + the spec §10 keys (§2.13) |
| `backend/package.json` (42) | same | copy and edit | the new JSON in §2.14 |
| `backend/.env.example` (290) | same | rewrite | the new file in §5.6 |
| `backend/src/wallets/variants.js` (94), `variants.test.js` (122, 9) | none | not copied | roles are the literals `dev`/`bundle` |
| `backend/data/*`, `backend/.env` | none | never copied | fresh keystore and passphrase (spec §13) |
| frontend/src/main.jsx | frontend/src/main.jsx | copy and edit | L24 theme key → `montra-launcher.theme` |
| frontend/src/ThemeToggle.jsx | frontend/src/ThemeToggle.jsx | copy and edit | L17 KEY → `montra-launcher.theme` |
| frontend/src/format.js | frontend/src/format.js | copy as is | none |
| frontend/src/api.js | frontend/src/api.js | copy and trim | L17 → `montra-launcher.apiKey`; L54 → `montra:notice`; L15 → `deploy/nginx.conf`; strip `variant` (118, 124, 149, 162); delete `uploadLogo` 165-178; reword comments 58-67 and 94-116 |
| frontend/src/App.jsx | frontend/src/App.jsx | rewrite | keep the shell (1-6, 52, 105-119, 136-144, 151-153, 191, 319-332, 360-391, 476-478, 762-797, 859-951, 1350-1383); two-page sidebar Transfer/Launch; PAGE_TITLE; brand `montra·launcher` (783-785); health banner + 30 s poll; drop 7-30, 53-71, 120-135, 154-317, 393-474, 798-858, 953-1061, 1083-1177, 1314-1329; panels, steps, history and records move to the pages |
| `frontend/src/App.jsx` 661-664, 702-748 | `frontend/src/components/stepPlan.js` (beside the trimmed `quoteAsset.js`) | lift | pure `resolveSteps(plan)` (renumber, single `now`, chip, wait) + cases in `stepPlan.test.js` |
| (new) | frontend/src/pages/TransferPage.jsx, frontend/src/pages/LaunchPage.jsx | new | hold Sequence + Guide + panels; LaunchPage takes `DRAFT_FIELDS`, history (`/launches?limit=15`), the records divider, History and Activity |
| frontend/src/variant.js | — | not copied | consumers use literal roles `'dev'` / `'bundle'` |
| frontend/src/variant.test.js | — | not copied | all 6 cases dropped (v1/v2/v5 role tables) |
| frontend/src/styles.css | frontend/src/styles.css | copy whole | L2 `pons-launcher` → `montra-launcher`; L1816 `pons-here` → `montra-here`; optional: ETH → HYPE in comments (1034, 1293, 1406, 2458, 2472), cut 2231-2257 (`.seed-group-head`) and 3299-3306 (`.disperser-list`); keep `.disperse-panel`, `.pair-fund`, `.distribute`, `.protocol` |
| frontend/src/shell.css | frontend/src/shell.css | copy as is | none |
| frontend/vite.config.js | frontend/vite.config.js | copy and trim | L22 plugin name → `shared-commonjs`; reword 5-8; delete 33-72 (CONSOLE_ENTRY / DAPP_ENTRY / pageConfig); 74-77 → plain `defineConfig` (plugins, proxy :3100, outDir dist) |
| frontend/vite.dapp.config.js, frontend/dapp/index.html, frontend/scripts/dapp-size.mjs | — | not copied | dApp is a later phase |
| frontend/index.html | frontend/index.html | copy and edit | L6 title → `montra-launcher`; L9 favicon glyph p → m |
| frontend/package.json | frontend/package.json | copy and edit | name `montra-launcher-frontend`; build = `vite build`; drop ethers, three, lightweight-charts and space-grotesk; keep test `node --test "src/**/*.test.js"` |
| frontend/src/components/Section.jsx | same | copy as is | none |
| frontend/src/components/Step.jsx | same | copy as is | none |
| frontend/src/components/Sequence.jsx | same | copy and edit | L39 `layoutId` → `montra-here` (a prop, unique per page) |
| frontend/src/components/Guide.jsx | same | copy and trim | L12 → `montra-guide-open`; rewrite 40-48 (ponsfamily); L63 "signs nothing"; delete 67-110 → Montra blocks (HYPE deposit rule, pacing, anti-snipe); L122-123 → Transfer page |
| frontend/src/components/Modal.jsx | same | copy as is | optional: L54 comment drop "Relay" |
| frontend/src/components/Toaster.jsx | same | copy and edit | `pons:notice` → `montra:notice` (L8, 30, 31) |
| frontend/src/components/Address.jsx | same | copy as is | comments only: L59 ETH → HYPE, L57 drop "disperser list" |
| frontend/src/components/BackupControls.jsx | same | copy and trim | remove the `variant` prop (50, 60-64, 66-67, 73); untabbed titles and scope text (81-98); XLSX always offered (137) |
| frontend/src/components/backupScope.js | same | copy and trim | delete the variant.js import (L1); literal roles; drop the `variant` params (24, 43, 60, 88, 94); filename tag `MONTRA` (L101) |
| frontend/src/components/backupScope.test.js | same | copy and trim | fixture roles 5-12 → `legacy` / `other`; drop `variant` args; delete case "a v2 backup covers v2 only" (L39-42) and L94/98-101 of the tierWord case; filenames expect `…pcs-MONTRA-…`; 13 of 14 kept |
| frontend/src/components/xlsx.js | same | copy as is | none |
| frontend/src/components/xlsx.test.js | same | copy as is | 5 cases kept |
| frontend/src/components/LogoField.jsx | same | copy and trim | no upload on pick; limits from `shared/inputLimits.js` (2 MB, PNG/JPEG/WebP/GIF, ≥64×64); `onChange({ name, type, size, width, height, dataUrl })`; drop `onUploading`; rewrite comments 4-10 (ponsfamily, pons) and L91, L112 |
| frontend/src/components/Share.jsx | same | copy and trim | keep `pct` / `pctRange` / `tokens` (1-36; L3 → supplyShare.js); rewrite the default Share (38-97) without range, cap or reverts |
| frontend/src/components/HistoryPanel.jsx | same | copy and trim | delete L26 (sameBlock); L25 → first buy + wallet total + quote symbol (fields of §1.5.4) |
| frontend/src/components/ActivityPanel.jsx | same | copy and trim | drop the `explorer` prop, the Address import (L3), deploy kind (KINDS L11, filter L173) and contract links (212-217); filters = the activity.js kinds; L124 lede |
| frontend/src/components/ResultPanel.jsx | same | copy and trim | generic readout: delete 2, 27-28, 42-90, 92-124, 126-143; the stats markup moves to the new PreflightPlan.jsx / LaunchResult.jsx |
| `frontend/src/components/DevWalletPanel.jsx` (334) | `frontend/src/components/DevWalletPanel.jsx` | copy and trim | drop `variant` and `rolesFor` (`:8`, `:45-46`); `roles.dev` → `'dev'`; no `variant` on BackupControls; `eth()` / `balanceEth` / ETH → `hype()` / `balanceHype` / HYPE; rewrite the lede `:109-113`; `:227-245` becomes the HyperEVM plain-EOA deposit rule (docs 114) |
| `frontend/src/components/WalletsPanel.jsx` (2,645) | `frontend/src/components/WalletsPanel.jsx` | copy and trim (riskiest; about 984 lines kept) | follow the section map. Cut seasoned, pair, quote, MC, top-up, basis, all-gas and cap code; keep generate, import, backup, the table, share and delete; `MAX_BUNDLE = maxWallets`; new props `quote`, `maxWallets`; new columns quote, token, `fundQuote`; keep the closing lines `:673`, `:1423` (guard), `:2286` |
| `frontend/src/components/FundPanel.jsx` (755) | `frontend/src/components/FundPanel.jsx` | rewrite | a fund job (`POST /transfer/fund` + poll + stop/resume); keep `when()` `:38-43`, the job summary `:48-65`, `act` `:159-177`, the poll pattern `:245-266`, targets `:268-277`, `fundGate` `:297-302`, the start/stop and runs-table visuals `:430-455`, `:607-692`, `:710-752`; no Relay, disperser or pacedFunding |
| `frontend/src/components/FundPanel.jsx` `:494-531` | `frontend/src/components/SweepPanel.jsx` (new) | rewrite | a sweep job (`POST /transfer/sweep {walletIds, token?}` + poll); wallet selection, a token field, the `.spend` button |
| `frontend/src/components/LaunchForm.jsx` (733) | `frontend/src/components/LaunchForm.jsx` (+ new `PreflightPlan.jsx`, `LaunchResult.jsx`) | rewrite | Montra menu selects (quote, tier, window), supply, the fee-route editor, first buy; `/launch/preflight` then `/launch {planId, confirm}` as a job; keep `BLANK` (farcaster → extra), `onDraft`, the freeze/confirm pattern `:272-294`, `launchGate`, the token grid `:369-414`, the arm block `:615-675`, the Modal `:680-707`; every pons string sits in dropped ranges |
| `frontend/src/components/SellPanel.jsx` (491) | `frontend/src/components/SellPanel.jsx` | copy and trim (heavy) | delete `routeLabel`, preflight, the plan, the Route column and both no-slippage notices; add wallet checklist, %, slippage, proceeds-to-dev toggle; `POST /sell {token, walletIds, percent, slippageBps, proceedsTo, confirm}` as a job with a poll; ETH received → Received ({quote}); no `variant` |
| `frontend/src/components/fundShortfall.js` (239) | `frontend/src/components/fundShortfall.js` | copy and trim | delete `topUpPlan` `:164-239` and `ceilTo`/`WRITE_PLACES` `:54-80`; add `{balanceKey, fundKey}` options; import from `./decimal.js`; rewrite the header |
| `frontend/src/components/fundShortfall.test.js` (229, 16 cases) | `frontend/src/components/fundShortfall.test.js` | copy and trim | import `fundShortfall` only; `balanceEth` → `balanceHype`; delete `:60`, `:83-88` and `:91-229` (12 cases); 4 kept |
| `frontend/src/components/pacedFunding.js` (88) + `.test.js` (187, 11 cases) | none | drop | the server fund job and `send/scheduler.js` replace the browser-paced disperser loop |
| `frontend/src/components/autoFill.js` (302) | `frontend/src/components/autoFill.js` | copy and trim | keep `splitTotal` and a native-only `fillAction({symbol, bundleCount, totalBuy})`; delete `:16-55`, `:98-142`, `:175-302` |
| `frontend/src/components/autoFill.test.js` (396, 35 cases) | `frontend/src/components/autoFill.test.js` | copy and trim | delete 25 cases (`:101-153`, `:171`, `:192`, `:209`, `:233`, `:239-396`); edit `:163`, `:177`, `:220`, `:228` (`paired` → `symbol: 'MONTRA'`, HYPE default); 10 kept |
| `frontend/src/components/pairBalance.js` (157) | `frontend/src/components/decimal.js` | copy and trim | keep `toUnits`/`fromUnits` `:20-54`; delete `:56-157`; rewrite the header |
| `frontend/src/components/pairBalance.test.js` (160, 16 cases) | `frontend/src/components/decimal.test.js` | copy and trim | import from `./decimal.js`; keep `:8`, `:15`, `:23`; delete `:29-160` (13 cases) |
| `frontend/src/components/quoteAsset.js` (648) | `frontend/src/components/stepPlan.js` | copy and trim | `ALL_STEPS = [dev, wallets, fund, launch, sell]`; `stepOrder()` takes no args; `stepNeed` without the quote, disperser, swap and paired branches; `fundGate` without the disperser; `launchGate` without `overExempt`; delete `:77-204`, `:376-578`, `:620-648`; App.jsx imports change (§3); also holds `resolveSteps` |
| `frontend/src/components/quoteAsset.test.js` (760, 60 cases) | `frontend/src/components/stepPlan.test.js` | copy and trim | the new import list; `NUMS = {dev:1, wallets:2, fund:3, launch:4, sell:5}`; edit 16 cases, delete 44 (`:37`, `:53`, `:64-192`, `:244`, `:260`, `:306`, `:319`, `:364-760`) |
| `shared/bundleShare.js` (771) | `shared/units.js` | lift | 46 `BPS`, 60-76 `parseAmount`, 84-92 `formatUnitsStr`, 100-108 `toBig`, 359-367 `bpsOf`; reword 49-59; the rest is not copied (`supplyShare.js` is new) |
| `shared/bundleShare.test.js` (385, 20) | `shared/units.test.js` | lift | 48-57 only, `parseEthToWei(x)` → `parseAmount(x, 18)`; the other 19 cases are not copied |
| `shared/bundleShare.erc20.test.js` (146, 6), `shared/bundleShare.pair.test.js` (268, 8) | none | not copied | pons v1/v2 pricing |
| `package.json` (36) | same | copy and edit | name and description; drop scripts 23-28; add `check:live`; keep the workspaces; no `"type"` (the JSON in §5.2) |
| `ecosystem.config.js` (21) | same (root) | copy and edit | L6 `name: 'montra-launcher'` |
| `deploy/nginx.conf` (57) | same | copy and edit | L1, L24 rename; 35-37 → `client_max_body_size 4m` + comment; 47-54 comment (jobs, not a burst) |
| `deploy/nginx-rhbond.conf` (337) | none | not copied | 31 rhbond hits; dApp hosts are a later phase |
| `.gitignore` (11) | none | not copied | montra-launcher's own already covers `data/`, `*.keystore.json`, `.env`, `dist/`, `logs/` |
| `package-lock.json` (1,900) | none | not copied | carries the dApp's dependencies; regenerate with `npm install` |
| `README.md` (509) | none | not copied | pons/Robinhood prose throughout; montra-launcher writes its own |
