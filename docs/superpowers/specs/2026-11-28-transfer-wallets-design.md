# Transfer tab with its own wallets

**Date:** 2026-11-28
**Status:** approved by the operator ("Fully separate"; "go"). **Amended 2026-11-29:** the send goes through Relay (§8). The Launch tab's funding stays direct.

## Why

The Transfer tab showed balances, a fund panel and a sweep panel, but no way to see or
set up where money comes from or where it goes. The operator wants the Transfer tab to be
a one-to-many send tool with **its own wallets**, separate from the Launch tab's dev wallet
and bundle wallets:

- one **source** wallet,
- many **destination** wallets,
- a **send** from the source to the destinations (exact, top-up, split evenly),
- a **sweep** from the destinations back to the source.

The Launch tab does not change.

**Not in scope, by decision (amended 2026-11-29 for the send: §8):** Relay or any indirect or edge-breaking route. Every transfer
on this tab is a direct transfer from one address to another, visible on chain, as on the
Launch tab. Multi-hop chains, timed or jittered funding, and wallet "seasoning" are equally
out of scope. See `2026-11-28-console-ui-design.md` (Why) and `[[montra-launcher-port]]`.

## 1. Scopes

Two **scopes** name which wallets a request works on. The mapping is written once, in a
pure backend module, and mirrored once in a pure frontend module:

| scope | source role | target role | approves Montra's router |
| --- | --- | --- | --- |
| `launch` | `dev` | `bundle` | yes (an ERC-20 quote must be approved for buys) |
| `transfer` | `source` | `dest` | **no** (nothing on this tab buys) |

- `scope` is an optional field on every wallet and transfer request. **It defaults to
  `launch`**, so every request the Launch tab makes today keeps its exact meaning.
- An unknown scope is a 400.
- The two scopes share no roles, so a request in one scope cannot name a wallet of the
  other. This is the isolation the operator chose. It is enforced on the server, never only
  in the UI.

## 2. Keystore

- Roles become `dev`, `bundle`, `source`, `dest`.
- Singleton roles become `dev` and `source`: at most one of each per user. `add()` already
  enforces singletons through `SINGLETON_ROLES`; `restore()` from the archive currently
  checks only `dev` and must check every singleton role.
- No change to encryption, the archive, export or the file format. A key is still in the
  keystore at most once: one key, one role.
- The existing `walletWithRole(role)` and `walletsWithRole(role)` helpers carry the new roles;
  `devWallet()` and `bundleWallets()` stay as they are for the launch paths.

## 3. Backend routes and jobs

### 3.1 Wallets (`routes/wallets.js`)

- `GET /wallets?scope=` returns `{ dev, wallets }` **for that scope**: `dev` is the scope's
  source wallet (or `null`) and `wallets` its target wallets. The shape is unchanged so the
  same panels render either scope. **Fix:** today `wallets` is "every role but `dev`", which
  would leak `source` and `dest` wallets into the Launch tab's bundle list; it becomes "the
  scope's target role" exactly.
- `POST /wallets/generate` and `/wallets/import` accept the four roles. The per-user cap
  (`MAX_WALLETS`, 25) applies to each **target** role on its own: 25 bundle wallets and 25
  destination wallets.
- `POST /wallets/backup` takes a `scope`. Its floor is that scope's two roles; `role` and
  `walletIds` only narrow it, as today. **Amended by the final review:** the Launch tab's
  backup used to be the whole keystore and is now the launch scope only, so its dialog, its
  in-file note and its full-export file name (`…-launch-wallets-…`) say so, and name the other
  tab's wallets as not included. A complete set of keys is one backup from each tab.
- `DELETE /wallets/:id` and `POST /wallets/export` stay role-agnostic (they act on one wallet
  the operator chose by id).

### 3.2 Transfers (`routes/transfer.js`, `jobs/fund.js`, `jobs/sweep.js`)

- `POST /transfer/fund { scope, … }`:
  - the signer is the **scope's source wallet**;
  - every target must be one of the **scope's target wallets**; any other id is a 400 naming it;
  - in the `transfer` scope the router approval never runs, whatever the body says;
  - the job records `data.scope`.
- `POST /transfer/sweep { scope, walletIds, … }`:
  - every wallet must be one of the scope's targets;
  - the destination is the **scope's source wallet**;
  - the job records `data.scope`.
- **Resume** of either job reads `job.data.scope`. A job saved before this change has no
  scope and is a `launch` job.
- `GET /transfer/budget?scope=` counts the scope source's mined transfers and approvals in
  the last 24 h (Montra's 600 non-trade sends a day are per account, so each source has its
  own budget). With no source wallet it answers **404** with a plain message instead of
  today's 500.
- Pacing, nonces, the pending-send guards, dry-run and Montra's refusal handling are
  unchanged: they are per account already, and the source is just another account.

### 3.3 What must not change

`routes/launch.js`, `jobs/launch.js`, `jobs/preflight.js`, `routes/sell.js` and `jobs/sell.js`
use `devWallet()` and `bundleWallets()` only. They therefore never see `source` or `dest`
wallets, and they are not edited.

## 4. Frontend

### 4.1 The Transfer tab

```
Quote
Source wallet            the one source: address, balance, Generate / Import, backup
Destination wallets      many: list with balances, Generate N / Import keys
Send — one to many       From 0x3f5C…f0bE · 2.5 HYPE  →  3 of 5 wallets · 0.75 HYPE
                         per-wallet amounts (blank = skip), exact / top-up, split evenly
Sweep back to source     destinations → source
Recent jobs              each job labelled Launch or Transfer
```

Panels are unnumbered (`n: null`, eyebrow "Transfer") and threaded on the same spine.
Their states are derived from `{ hasSource, destCount }`: source done once it exists,
destinations done once there is at least one, send and sweep `now` once both exist.

### 4.2 Reuse, with a `scope` prop

`DevWalletPanel`, `WalletsPanel`, `FundPanel`, `SweepPanel` and `BackupControls` take a
`scope` (`'launch'` by default). The scope decides:

- the role used to generate and import (`dev`/`bundle` or `source`/`dest`);
- the `scope` sent with every API call;
- the saved job id key: `launch` keeps today's `montra-launcher.fundJob` /
  `montra-launcher.sweepJob` so saved launch jobs survive; `transfer` uses
  `montra-launcher.transfer.fundJob` / `montra-launcher.transfer.sweepJob`;
- the copy: nothing on the Transfer tab mentions launching, buying, the creator, steps or the
  token box;
- what is hidden on Transfer: `WalletsPanel`'s token box and token column, `FundPanel`'s
  router-approval checkbox, `SweepPanel`'s token option.

`ConsolePage` holds **two** wallet data sets, one per scope, each with its own `reload`.
The Launch view mounts the launch instances; the Transfer view mounts separate transfer
instances. Every panel is still mounted once and hidden with `hidden`, never unmounted.

**This replaces one decision of the UI rework spec:** fund and sweep are no longer the same
instance on both tabs, because they now act on different wallets.

### 4.3 From → To

A pure helper, `sendSummary`, turns the source wallet and the per-wallet amounts into
`{ recipients, totalWei, sourceWei, short }` in BigInt base units. `FundPanel` shows it on
both tabs as one line above its table:

> From **0x3f5C…f0bE** · 2.5 HYPE → **3 of 5** wallets · 0.75 HYPE

When the total exceeds what the source holds, the figure takes the existing warn ink and
says how much is missing. Unread balances (`null`) are never counted as zero in a way that
hides them: the line says the source balance is unread.

### 4.4 Removed

`BalancesPanel` and its `balanceTotals` helper and tests, if nothing else imports them: the
source and destination panels now show the balances.

### 4.5 Unchanged

The Launch tab's seven steps, its fund and sweep, the sidebar step list and the
current-step logic. `consoleSteps.js` keeps the seven launch steps; their `views` become
`['launch']` only, and the transfer panels' states come from a separate pure
`transferState(key, facts)`.

## 5. Error handling

- A missing source wallet: the route answers 404 with "no source wallet yet — generate or
  import one first"; the Send panel says the same in place of its form, as the Launch fund
  panel does for a missing dev wallet.
- A target from the wrong scope: 400 naming the wallet. The UI never offers one, so this is
  a server-side guarantee, not a user path.
- Every existing guard (dry-run, sends paused, pending sends, same-mode, resume) applies to
  both scopes unchanged.

## 6. Testing

- **Backend (`node --test`):**
  - the scope map and `scopeOf` (defaults, unknown scope);
  - keystore: the new roles, both singletons, `restore()` refusing a second source;
  - `GET /wallets`: each scope returns only its own roles; the Launch list never contains a
    `source` or `dest` wallet (the leak, pinned);
  - generate/import: the cap counts bundle and dest separately;
  - backup: the transfer scope exports only source and dest;
  - fund: transfer scope signs from the source; refuses a bundle wallet; never approves;
    launch scope refuses a dest wallet; a scopeless saved job resumes as launch;
  - sweep: transfer scope sends to the source; refuses a bundle wallet;
  - budget: per-scope count; 404 with no source;
  - the existing 594 keep passing.
- **Frontend (`node --test`):** the frontend scope map; `sendSummary` (totals, short, unread,
  zero recipients); `transferState`; the updated `consoleSteps` views; `backupScope` per
  scope.
- **Browser, dry run:** both tabs, dark and light, with fixture data intercepted in the
  browser (no keys created, no POST): the Transfer tab shows source → destinations → send →
  sweep; the Launch tab is unchanged; switching tabs never mixes the two sets.

## 7. Not in this spec

Indirect funding on the Launch tab (the Transfer tab's send goes through Relay since §8);
sending to arbitrary pasted addresses; any wallet as a source; moving a wallet between scopes
(`setRole` exists in the keystore but no route exposes it, and none is added).

## 8. Amendment (2026-11-29): the send goes through Relay

**Why.** The operator wants their own transfers between their own wallets kept off the chain's
direct record. The Launch tab is unchanged: its dev wallet still funds the bundle wallets directly
(`jobs/fund.js`), and the scope isolation of §1 still keeps the two tabs' wallets apart.

**What.** `POST /transfer/fund` in the `transfer` scope creates a fund job with `data.relay: true`,
run by `jobs/relayFund.js`. HYPE only; any other quote is a 400. Exact and Top up are both taken (Top up
since the second amendment below). One wallet at a time:

1. Quote Relay (Elysium to Elysium, HYPE to HYPE, `EXACT_OUTPUT`, `useDepositAddress`, `strict`,
   refunds to the source). With `RELAY_API_KEY` set the quote goes to `/quote/v3`, otherwise to
   `/quote/v2`. v2 is deprecated and retires on 2027-02-23. Relay rate-limits quotes (50 a minute
   with a key; no keyless figure is published), so wallets are quoted `RELAY_QUOTE_GAP_MS` apart
   and at most `RELAY_WALLETS_PER_MIN` (default 4) in any minute, counted from the quote times on
   the job's records so that a Resume cannot burst past the cap.
2. Check the deposit before signing: Elysium; from the source; a plain transfer (no calldata) to
   Relay's deposit address; quoted for this recipient and exactly this amount; and a fee no larger
   than the greater of `RELAY_MAX_FEE_BPS` of the amount and `RELAY_MAX_FEE_HYPE`.
3. Record the request (`data.relayResults[walletId]`: request id, deposit address, amounts) on
   the job **before** signing.
4. Send the deposit through `runStep` (step `hype:<walletId>`, kind `transfer`).
5. Poll `GET /intents/status/v3` until Relay reports the fill. Only `success` (with a fill hash)
   and `refund` are final, and `failure` is final only once `refundFailReason` is set. A refund
   or final failure stops the job. Still unfinished after `RELAY_STATUS_TIMEOUT_MS`, the job fails
   and Resume checks again.

**Resume.** A mined, dropped or pending deposit is never quoted again: `runStep` skips it or resends
its own bytes, and the job goes on waiting for the fill of the request on record. A wallet
recorded as refunded or failed is skipped. The job then still fails naming it, so the operator
starts a new send for it.

**Dry run.** The quotes are real (the source and destination addresses go to Relay). The deposits are
signed and nothing is broadcast; no fill is awaited.

**What it does not hide.** Relay's public API and explorer list the source (`user`) and the
`recipient` of every request. The sweep (§3.2) stays a direct transfer from each destination to the
source.

**Second amendment (2026-11-29): Top up, and no second send to a wallet Relay is still paying.**
The operator asked for a check that a wallet is not funded again.

- **Top up.** Before a wallet's turn in the pacing, the job reads its balance.
  - A wallet already holding the row's amount is skipped: no quote, no deposit. Its record is
    `status: 'skipped'` with `heldWei`.
  - Otherwise Relay is quoted for the difference only. The record's `amountWei` is that difference,
    and it also keeps `targetWei` and `heldWei`.
  - A balance that cannot be read fails the job before that wallet is quoted.
  - Resume never re-plans a deposit that may land or has landed from the balance, as on the Launch tab.
- **The double-pay guard** (`assertNoUnfinishedRelay`). `POST /transfer/fund` and the resume route
  refuse (409) a wallet that another Relay fund job may still pay. That is a job whose record for the
  wallet is not final (`success`, `refund`, `failure`, `skipped`, `dry-run`) and whose deposit step
  is mined, or signed or sent with its bytes.
  - Neither existing guard sees this case. The pending-send guard ignores a mined deposit, and the
    balance does not include a fill Relay has not made.
  - Relay's status is read before refusing. A request Relay reports paid, refunded or failed for good
    does not block, so a job that can no longer be resumed blocks only until Relay finishes. An
    unreadable status refuses.
  - On resume, the job's own records are excluded, and so are its wallets that are already final.
