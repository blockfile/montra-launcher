# Transfer tab with its own wallets — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Transfer tab its own source wallet and destination wallets, isolated from
the Launch tab's dev and bundle wallets, with a one-to-many direct send and a sweep back.

**Architecture:** Two *scopes* — `launch` (dev → bundle) and `transfer` (source → dest) —
defined once in a pure backend module and mirrored once in a pure frontend module. Two new
keystore roles (`source`, singleton; `dest`, many). Every wallet and transfer route takes an
optional `scope` defaulting to `launch`, and the server refuses any wallet outside the
request's scope. The frontend reuses the existing panels with a `scope` prop; `ConsolePage`
holds one wallet data set per scope and mounts separate panel instances per tab.

**Tech Stack:** Node 24 + Express (CommonJS) backend, `node --test`; React 19 + Vite 8
frontend (ESM), `node --test` on pure modules only.

**Spec:** `docs/superpowers/specs/2026-11-28-transfer-wallets-design.md`

## Global Constraints

- **No Relay, no indirect funding, no multi-hop, no timed/jittered funding, no seasoning.**
  Every send is a direct transfer from the scope's source to a target, as today.
- **`scope` defaults to `launch`.** Every request the Launch tab makes today must keep its
  exact meaning and response shape. Launch-tab saved job keys stay
  `montra-launcher.fundJob` / `montra-launcher.sweepJob`.
- **Isolation is enforced on the server.** A request in one scope that names a wallet of the
  other scope is refused (400). The UI not offering it is not the guarantee.
- **Do not edit** `routes/launch.js`, `jobs/launch.js`, `jobs/preflight.js`, `routes/sell.js`,
  `jobs/sell.js`. They use `devWallet()` / `bundleWallets()` and must stay blind to the new roles.
- **`hidden` never becomes conditional rendering** for a panel. A `later` step is never disabled.
- **Both themes** (dark, and `html[data-theme="light"]`) must keep working.
- **No new dependency.**
- **Never create keys in `backend/data/`, never send a POST from a browser check.** Browser
  checks intercept `GET /api/wallets*`, `GET /api/launches*`, `GET /api/transfer/budget*` and
  `GET /api/jobs*` with fixtures.
- Test counts at the start: **backend 594**, **frontend 91**. Never let either fall.
- Commit after each task in the repo's voice (lower-case `type: subject`, a body that says
  why), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Backend tests: `npm test --workspace backend`. Frontend: `npm test --workspace frontend`.
  Build: `npm run build --workspace frontend`.

---

### Task 1: Scopes and keystore roles (backend)

**Files:**
- Create: `backend/src/wallets/scopes.js`, `backend/src/wallets/scopes.test.js`
- Modify: `backend/src/wallets/keystore.js` (`ROLES`, `SINGLETON_ROLES`, `restore()`, the role comment)
- Test: `backend/src/wallets/keystore.roles.test.js` (extend)

**Interfaces:**
- Produces: `SCOPES`, `scopeOf(name)`, `sourceWallet(ks, scope)`, `targetWallets(ks, scope)`,
  `rolesOf(scope)` from `backend/src/wallets/scopes.js`. Tasks 2 and 3 use them.

- [ ] **Step 1: Write the failing scope tests** — `backend/src/wallets/scopes.test.js`:

```js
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
```

- [ ] **Step 2: Run it — expect "Cannot find module './scopes'".**

- [ ] **Step 3: Write the module** — `backend/src/wallets/scopes.js`:

```js
'use strict';

// Which wallets a request works on. The Launch tab's dev wallet funds its bundle
// wallets; the Transfer tab's source wallet sends to its destination wallets. The two
// scopes share no role, so a request in one cannot name a wallet of the other — the
// isolation is a property of these four strings, enforced on the server.
//
// Neither scope routes money anywhere but directly from its source to its targets.

const SCOPES = Object.freeze({
  launch: Object.freeze({ name: 'launch', source: 'dev', targets: 'bundle', approvesRouter: true }),
  transfer: Object.freeze({ name: 'transfer', source: 'source', targets: 'dest', approvesRouter: false }),
});

const fail = (status, message) => Object.assign(new Error(message), { status });

/** The scope a request names. Missing means launch, so older callers keep their meaning. */
function scopeOf(name) {
  if (name === undefined || name === null || name === '') return SCOPES.launch;
  if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(SCOPES, name)) return SCOPES[name];
  throw fail(400, `scope must be "launch" or "transfer" (got "${String(name)}")`);
}

/** The scope's source wallet, or a 404 that says which one is missing. */
function sourceWallet(ks, scope) {
  const w = ks.walletWithRole(scope.source);
  if (!w) throw fail(404, `no ${scope.source} wallet yet — generate or import one first`);
  return w;
}

function targetWallets(ks, scope) {
  return ks.walletsWithRole(scope.targets);
}

function rolesOf(scope) {
  return [scope.source, scope.targets];
}

module.exports = { SCOPES, scopeOf, sourceWallet, targetWallets, rolesOf };
```

- [ ] **Step 4: Run — the scope tests pass.**

- [ ] **Step 5: Keystore roles, test first.** In `keystore.roles.test.js` add tests (follow
  the file's existing setup for a temp keystore and passphrase):
  - `add()` accepts `source` and `dest`;
  - a second `source` is refused like a second `dev`;
  - many `dest` wallets are allowed;
  - an unknown role is still refused;
  - `restore()` of an archived `source` wallet is refused when a `source` exists (archive one,
    add another, restore the first → throws "a source wallet already exists");
  - `devWallet()` and `bundleWallets()` never return a `source` or `dest` wallet.
  Run — expect the new ones to fail.

- [ ] **Step 6: Implement.** In `keystore.js`:
  - `const ROLES = new Set(['dev', 'bundle', 'source', 'dest']);`
  - `const SINGLETON_ROLES = new Set(['dev', 'source']);`
  - `restore()`: replace `if (record.role === 'dev' && store.wallets.some((w) => w.role === 'dev'))`
    with a check over `SINGLETON_ROLES`, message `a ${record.role} wallet already exists — delete it first`.
  - Update the comment above `ROLES` ("The only two roles…") to name all four and the two
    scopes (`wallets/scopes.js`).

- [ ] **Step 7: Run the backend suite — 594 + new, all pass.**

- [ ] **Step 8: Commit** — `feat(wallets): source and destination roles, and the two scopes`.

---

### Task 2: Wallet routes take a scope (backend)

**Files:**
- Modify: `backend/src/routes/wallets.js`
- Test: extend `backend/src/routes/routes.test.js` or add `backend/src/routes/wallets.scope.test.js`
  (follow the existing route-test pattern: `test/helpers/server.js`, a temp keystore, the fake RPC)

**Interfaces:**
- Consumes: `scopeOf`, `rolesOf`, `SCOPES` (Task 1).
- Produces: `GET /api/wallets?scope=launch|transfer` → `{ dev, wallets }` for that scope;
  `POST /api/wallets/backup { scope, … }`.

- [ ] **Step 1: Tests first.** Cover:
  1. With dev, 2 bundle, source, 3 dest in the keystore: `GET /wallets` (no scope) returns
     `dev` = the dev wallet and `wallets` = exactly the 2 bundle wallets — **no** source or dest
     (this pins the leak); `GET /wallets?scope=transfer` returns `dev` = the source and
     `wallets` = exactly the 3 dest wallets; `?scope=nope` → 400.
  2. `POST /wallets/generate { role: 'dest', count: 2 }` works; `{ role: 'source' }` twice →
     the second refused; `{ role: 'admin' }` → 400.
  3. The cap counts per target role: with `MAX_WALLETS` at its test value, filling `bundle` to
     the cap still allows `dest` wallets, and vice versa; the cap message names the role.
  4. `POST /wallets/backup { confirm: true, scope: 'transfer' }` returns only source + dest
     keys; with no scope, only dev + bundle (unchanged); `{ scope: 'transfer', role: 'dev' }` → 400.

- [ ] **Step 2: Implement** in `routes/wallets.js`:
  - The role set used by `assertRole` becomes the four roles; its error message lists them.
  - `assertBundleRoom` → `assertRoom(ks, role, adding)`: applies to `bundle` and `dest`, each
    counted with `ks.walletsWithRole(role)`; the message says "bundle wallets" or "destination
    wallets".
  - `GET /wallets`: `const scope = scopeOf(req.query && req.query.scope)`; balances are read for
    the scope's wallets only; respond
    `{ dev: <scope source view or null>, wallets: <scope target views> }`, filtering with
    `w.role === scope.source` and `w.role === scope.targets`. Keep the `quote`/`token`
    handling as is. A comment says `dev` is "the scope's source" and why the shape is kept.
  - `POST /wallets/backup`: `const scope = scopeOf(body.scope)`; `own = new Set(rolesOf(scope))`;
    everything else as today (role must be in `own`; ids only narrow).
  - Errors from `scopeOf` carry `status: 400` and pass through the existing error handling.

- [ ] **Step 3: Run the backend suite.** Commit — `feat(wallets): every wallet route works in one scope`.

---

### Task 3: Fund, sweep and budget take a scope (backend)

**Files:**
- Modify: `backend/src/routes/transfer.js`, `backend/src/jobs/fund.js`, `backend/src/jobs/sweep.js`
- Test: extend `backend/src/routes/transfer.test.js`, `backend/src/jobs/fund.test.js`,
  `backend/src/jobs/sweep.test.js` (follow their existing fakes)

**Interfaces:**
- Consumes: `scopeOf`, `sourceWallet`, `targetWallets` (Task 1).
- Produces: `runFund(ctx, handle, { keystore, scope })`, `runSweep(ctx, handle, { keystore, scope })`
  (`scope` is a scope object; absent → launch). `job.data.scope` is `'launch'` or `'transfer'`.

- [ ] **Step 1: Tests first.** Cover:
  1. `POST /transfer/fund { scope: 'transfer', targets: [<dest ids>] }` creates a job with
     `data.scope === 'transfer'` and every transfer step's `from` is the **source** address.
  2. Same request naming a **bundle** wallet id → 400 naming it; a launch-scope request naming
     a **dest** id → 400.
  3. A transfer-scope fund with an ERC-20 quote and `approveQuote: true` produces **no**
     approval step (the job's `approveQuote` is stored false).
  4. A launch-scope fund (no `scope` in the body) behaves exactly as before — the existing
     tests must pass unedited.
  5. `POST /transfer/sweep { scope: 'transfer', walletIds: [<dest ids>] }`: every sweep transfer
     goes **to the source** address; a bundle id → 400.
  6. Resume: a fund job and a sweep job created with `scope: 'transfer'` resume signing from /
     sweeping to the source; a job record **without** `data.scope` (as saved before this
     change) resumes as launch.
  7. `GET /transfer/budget?scope=transfer` counts only the source's mined transfers/approvals;
     with no source wallet → **404** "no source wallet yet"; with no dev wallet and no scope →
     404 "no dev wallet yet" (was 500).

- [ ] **Step 2: Implement.**
  - `routes/transfer.js`:
    - fund: `const scope = scopeOf(body.scope)`; targets map from `targetWallets(ks, scope)`;
      the not-found message says "is not one of your ${scope.targets === 'bundle' ? 'bundle' : 'destination'} wallets";
      `const src = sourceWallet(ks, scope)` replaces `ks.devWallet()`;
      `approveQuote: scope.approvesRouter && Boolean(approveQuote)`;
      job data gains `scope: scope.name`; `runFund(ctx, h, { keystore: ks, scope })`.
    - fund resume: `const scope = scopeOf(job.data.scope)`; accounts start with
      `sourceWallet(ks, scope).address`.
    - sweep and sweep resume: same pattern with `targetWallets` and `runSweep(…, { keystore: ks, scope })`.
    - budget: `const scope = scopeOf(req.query && req.query.scope)`;
      `const src = sourceWallet(keystoreFor(req.user.id), scope).address.toLowerCase()`; the rest as is.
      Errors with `status` pass through the existing handler (404 stays 404).
  - `jobs/fund.js`: `runFund(ctx, handle, { keystore, scope = SCOPES.launch })`; the signer is
    `keystore.signer(sourceWallet(keystore, scope).id)`; the approval block runs only when
    `scope.approvesRouter && approveQuote`.
  - `jobs/sweep.js`: `runSweep(ctx, handle, { keystore, scope = SCOPES.launch })`; the
    destination is `sourceWallet(keystore, scope).address`.
  - Rename the local `dev` variables where they now mean "the scope's source" (`src`), and fix
    any comment that says the dev wallet when it now means the scope's source.

- [ ] **Step 3: Run the backend suite.** Commit — `feat(transfer): fund and sweep act in one scope; a missing source is a 404`.

---

### Task 4: Frontend scope plumbing and pure helpers

**Files:**
- Create: `frontend/src/lib/scopes.js` + `scopes.test.js`, `frontend/src/lib/sendSummary.js` + `sendSummary.test.js`
- Modify: `frontend/src/api.js`, `frontend/src/components/backupScope.js` (+ its test),
  `frontend/src/lib/consoleSteps.js` (+ its test)

**Interfaces:**
- Produces: `SCOPES`, `scopeOf(name)` (frontend); `sendSummary({ sourceHype, amounts })`;
  `transferState(key, facts)` and `TRANSFER_PANELS` in `consoleSteps.js`; `api.wallets({ quote, token, scope })`,
  `api.budget(scope)`, `api.generate(count, label, role)` (unchanged), `api.backup({ scope, … })`;
  `fund`/`sweep` bodies carry `scope`. Tasks 5-7 use these.

- [ ] **Step 1: Frontend scope map, test first** — `frontend/src/lib/scopes.js`:

```js
// The frontend's copy of the backend's scopes (backend/src/wallets/scopes.js). The
// server enforces the isolation; this only decides which role a panel creates, which
// scope it sends, and where it keeps its saved job ids. Launch keeps the keys it
// always had, so a launch job saved before this change is still found.

export const SCOPES = Object.freeze({
  launch: Object.freeze({
    name: 'launch',
    source: 'dev',
    targets: 'bundle',
    approvesRouter: true,
    jobKeys: Object.freeze({ fund: 'montra-launcher.fundJob', sweep: 'montra-launcher.sweepJob' }),
  }),
  transfer: Object.freeze({
    name: 'transfer',
    source: 'source',
    targets: 'dest',
    approvesRouter: false,
    jobKeys: Object.freeze({ fund: 'montra-launcher.transfer.fundJob', sweep: 'montra-launcher.transfer.sweepJob' }),
  }),
});

/** A scope by name; anything unknown is launch, the console's original meaning. */
export function scopeOf(name) {
  return name === 'transfer' ? SCOPES.transfer : SCOPES.launch;
}
```

  Tests: the roles; `approvesRouter`; the launch job keys are exactly the two old keys; the
  transfer keys differ from them; `scopeOf('transfer')`, `scopeOf()`/`scopeOf('x')` → launch.

- [ ] **Step 2: `sendSummary`, test first** — `frontend/src/lib/sendSummary.js`:

```js
// What a one-to-many send will do, in base units, before it is sent: how many wallets
// receive, how much leaves the source, and whether the source holds it. Amounts are
// base-unit strings ('' or '0' means that wallet is skipped). BigInt throughout.

const asWei = (v) => {
  if (v === undefined || v === null || v === '') return 0n;
  try { const n = BigInt(v); return n > 0n ? n : 0n; } catch { return 0n; }
};

export function sendSummary({ sourceHype, amounts }) {
  const list = Array.isArray(amounts) ? amounts : [];
  let totalWei = 0n;
  let recipients = 0;
  for (const a of list) {
    const w = asWei(a);
    if (w > 0n) { totalWei += w; recipients += 1; }
  }
  const unread = sourceHype === undefined || sourceHype === null || sourceHype === '';
  const sourceWei = unread ? null : asWei(sourceHype);
  return {
    recipients,
    of: list.length,
    totalWei,
    sourceWei,
    unread,
    short: unread ? null : totalWei > sourceWei ? totalWei - sourceWei : 0n,
  };
}
```

  Tests: three amounts with one blank → `recipients 2`, `of 3`, the right total; a total above
  the source → `short` is the difference; equal → `0n`; `sourceHype: null` → `unread: true`,
  `short: null`, `sourceWei: null`; garbage and negative amounts count as skipped; empty list →
  `recipients 0`, `totalWei 0n`; a value above 2^53 sums exactly.

  (FundPanel's amounts are in decimal units in its inputs; Task 5 converts them with the
  existing `parseUnits` from `shared/units.js` before calling this. Gas is not included; the
  line says "plus gas".)

- [ ] **Step 3: `consoleSteps.js`** — test first:
  - every one of the seven `STEPS` has `views: ['launch']` (fund and sweep are no longer on the
    transfer view — the transfer tab has its own instances);
  - `visibleSteps('transfer')` is `[]`; `visibleSteps('launch')` is the seven, in order;
  - new `TRANSFER_PANELS`: `[{ key: 'source', id: 'transfer-source', title: 'Source wallet' },
    { key: 'dest', id: 'transfer-dest', title: 'Destination wallets' },
    { key: 'send', id: 'transfer-send', title: 'Send — one to many' },
    { key: 'sweep', id: 'transfer-sweep', title: 'Sweep back to source' }]`;
  - new `transferState(key, { hasSource, destCount })`: `source` → done if `hasSource` else now;
    `dest` → done if `destCount > 0`, now if `hasSource`, else later; `send` and `sweep` → now
    if `hasSource && destCount > 0`, else later; an unknown key → later.
  Update the existing tests that asserted the transfer view is fund + sweep. `currentStep`,
  `stepState` and `stepModel` are otherwise unchanged.

- [ ] **Step 4: `api.js`.** `wallets({ quote, token, scope })` passes `scope` only when it is
  `'transfer'` (so launch URLs are byte-identical to today); `budget(scope)` likewise
  (`/transfer/budget?scope=transfer`); `backup(opts)` passes `opts.scope` through. `fund(body)`
  and `sweep(body)` already send the body as given — callers add `scope`.

- [ ] **Step 5: `backupScope.js`.** `tabWallets(wallets, scope = 'launch')` uses the scope's two
  roles as the floor; `role` narrows only within them. Extend its test for the transfer scope
  (`source`/`dest` only; a `dev` role on the transfer scope matches nothing).

- [ ] **Step 6: Run frontend tests and build.** Commit — `feat(ui): the scope map, the send summary, and the transfer panels' states`.

---

### Task 5: FundPanel and SweepPanel in a scope

**Files:**
- Modify: `frontend/src/components/FundPanel.jsx`, `frontend/src/components/SweepPanel.jsx`, `frontend/src/styles.css` (only if a rule is needed for the From → To line)

**Interfaces:**
- Consumes: `scopeOf`, `sendSummary` (Task 4); `parseUnits` from `shared/units.js`.
- Produces: `<FundPanel scope="launch|transfer" …>`, `<SweepPanel scope="launch|transfer" …>`;
  both default to launch and keep every existing prop.

- [ ] **Step 1: FundPanel.**
  - `const sc = scopeOf(scope)`; the saved job key is `sc.jobKeys.fund` (replacing the
    module-level `JOB_KEY`); `api.budget(sc.name)`; the fund POST body adds `scope: sc.name`.
  - When `!sc.approvesRouter`, the router-approval checkbox is not rendered and the body sends
    `approveQuote: false`.
  - The `dev` prop is "the scope's source". Copy per scope: on launch, every existing string is
    unchanged; on transfer, say "the source wallet" and "destination wallets", and drop every
    reference to steps, the Launch tab, launching or buying.
  - **The From → To line**, on both scopes, above the table: compute the per-row amounts in
    base units (`parseUnits(value || '0', 18)`, guarded — an unparseable entry counts as skipped),
    call `sendSummary({ sourceHype: dev && dev.hype, amounts })`, and render:
    `From <Address value={dev.address}/> · <source HYPE> → <recipients> of <of> wallets · <total> HYPE (plus gas)`.
    When `short > 0n`, the total takes the existing warn ink and the line adds
    "— <short> HYPE more than the source holds". When `unread`, say "source balance unread".
    No source → the line is not shown (the panel already explains a missing source).
    Figures in the data face (`.mono`/`.num`), words in the UI face.
  - For an ERC-20 quote, show the quote total on the same line the same way (a second
    `sendSummary` over the quote amounts with the quote decimals and `dev.quote`).
- [ ] **Step 2: SweepPanel.** `sc.jobKeys.sweep`; the sweep body adds `scope: sc.name`; on
  transfer the token option is hidden (sweep HYPE and the quote only) and the copy says "back to
  the source wallet"; launch copy unchanged.
- [ ] **Step 3:** frontend tests + build. Commit — `feat(ui): fund and sweep work in either scope, and say from where to where`.

---

### Task 6: DevWalletPanel, WalletsPanel and BackupControls in a scope

**Files:**
- Modify: `frontend/src/components/DevWalletPanel.jsx`, `frontend/src/components/WalletsPanel.jsx`, `frontend/src/components/BackupControls.jsx`

**Interfaces:**
- Consumes: `scopeOf` (Task 4).
- Produces: `<DevWalletPanel scope=…>`, `<WalletsPanel scope=…>`, `<BackupControls scope=…>`, default launch.

- [ ] **Step 1: DevWalletPanel.** Generate and import use `sc.source` as the role (and as the
  default label). Copy per scope: launch unchanged; transfer: "The source wallet sends to every
  destination wallet and receives the sweep. It is separate from the Launch tab's dev wallet."
  plus the existing deposit guidance (fund it by depositing from a plain HyperEVM wallet; never
  from a contract or a 7702-delegated wallet), without any launch/first-buy/launch-fee wording.
  The delete/export/backup controls pass `scope`.
- [ ] **Step 2: WalletsPanel.** Generate/import use `sc.targets` as the role; the default label
  is `sc.targets === 'dest' ? 'dest' : 'bundle'`. On transfer: hide the token box and the token
  column, and replace the launch prose ("buys after the launch lands", "give each a buy amount")
  with "Destination wallets receive the send and are swept back to the source. They are separate
  from the Launch tab's bundle wallets." The cap message comes from the server and needs no change.
- [ ] **Step 3: BackupControls.** Pass `scope` to `api.backup` and to `backupScope`'s helpers;
  the dialog's wording names source/destination wallets on transfer.
- [ ] **Step 4:** frontend tests + build. Commit — `feat(ui): wallet panels create and back up the wallets of their scope`.

---

### Task 7: ConsolePage — two scopes, the Transfer tab, and cleanup

**Files:**
- Modify: `frontend/src/pages/ConsolePage.jsx`, `frontend/src/components/RecentJobsPanel.jsx`, `README.md`
- Delete (if nothing else imports them): `frontend/src/components/BalancesPanel.jsx`,
  `frontend/src/lib/balanceTotals.js`, `frontend/src/lib/balanceTotals.test.js`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Two data sets.** `ConsolePage` keeps today's launch wallet load untouched
  (`{ dev, wallets }`, its `reload`, its `loaded` flag, the quote/token query) and adds a
  transfer load (`api.wallets({ quote, scope: 'transfer' })`, its own `reloadTransfer` and
  `transferLoaded`). Each panel gets the reload of its own scope.
- [ ] **Step 2: The Transfer view.** After the quote row (still one instance, shared), render the
  transfer instances, each in `<div hidden={view !== 'transfer'}>`:
  `DevWalletPanel scope="transfer"` (source), `WalletsPanel scope="transfer"` (destinations),
  `FundPanel scope="transfer"` (send), `SweepPanel scope="transfer"` (sweep), with step props from
  `TRANSFER_PANELS` and `transferState` (`n: null`, `label: 'Transfer'`, `last` on the sweep).
  The launch instances keep their wrappers, now `hidden={view !== 'launch'}` for fund and sweep
  too (they were shared). Every panel is mounted once; no conditional rendering.
- [ ] **Step 3: Remove `BalancesPanel`** and its wrapper; delete it and `balanceTotals` (+ test)
  if `git grep` shows no other importer. If `describeTotal`/`sumBalances` is imported elsewhere,
  keep the module and say so.
- [ ] **Step 4: RecentJobsPanel.** Label each fund/sweep job "Launch" or "Transfer" from
  `job.data.scope` (absent → Launch), in the UI face, next to the job type.
- [ ] **Step 5: README.** Add a short "Transfer tab" section: its own source and destination
  wallets, separate from the Launch tab's; one-to-many direct sends and a sweep back; each source
  has its own Montra daily send budget; transfers are direct and visible on chain.
- [ ] **Step 6:** frontend tests + build; `git grep -n "BalancesPanel\|balanceTotals" frontend/src`
  returns nothing (or only the kept module, explained). Commit — `feat(ui): the Transfer tab has its own source and destination wallets`.

---

### Task 8: Look at it, both tabs, both themes

**Files:** whatever the walk finds, in `frontend/src`.

The dry-run servers run at `http://localhost:5173` (Vite) and `http://127.0.0.1:3101` (API,
`DRY_RUN=true`). **No keys created, no POST**: intercept `GET /api/wallets*` and route by its
`scope` query — launch fixtures (dev + 3 bundle) without `scope`, transfer fixtures (source +
4 dest, one with `hype: null`) with `scope=transfer` — plus `GET /api/transfer/budget*`,
`GET /api/launches*`, `GET /api/jobs*`. Clear every route (`page.unrouteAll`,
`context.unrouteAll`) when done.

- [ ] **Step 1: Transfer tab**, 1280 and 1440, dark and light: Source → Destinations → Send →
  Sweep → Recent jobs, in that order, unnumbered, on the spine; no launch wording anywhere on the
  tab; no token box; no approval checkbox; the From → To line shows the source, the count and the
  total, warns when short, says "unread" for an unread source.
- [ ] **Step 2: Launch tab**: unchanged from before — seven steps, the sidebar list, one current
  step, its fund and sweep showing the **launch** wallets, not the transfer ones.
- [ ] **Step 3: Isolation in the UI**: type an amount in the Transfer Send panel, switch to Launch
  — Launch's fund panel does **not** show it (different instances now); switch back — it is still
  there. `#transfer-send` and `#step-fund` are different nodes.
- [ ] **Step 4:** fix any fallout (spacing, copy, font face, overflow) — no redesign. Screenshots
  `transfer-dark.png`, `transfer-light.png`, `launch-dark.png` to
  `.superpowers/sdd/2026-11-28-transfer-wallets/`, looked at.
- [ ] **Step 5:** commit fixes one coherent change at a time.

---

## Final check

- [ ] Backend ≥ 594 + new, frontend ≥ 91 + new, 0 failures; build clean.
- [ ] `git grep -niE "relay" -- backend/src frontend/src` finds nothing new.
- [ ] Launch-tab requests unchanged: no `scope` on any launch URL or body that did not have one.
- [ ] `git status` clean.
