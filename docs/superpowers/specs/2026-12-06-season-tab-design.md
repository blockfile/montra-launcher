# Season tab: wallet seasoning

**Date:** 2026-12-06
**Status:** approved by the operator ("Everything V4 had"; "go start building"; default amount 0.05-0.15 HYPE).

## Why

Bundle and destination wallets generated minutes before they are used read as freshly minted. The
operator ran a seasoning tab ("V4") in pons-launcher: funding wallets drip the native coin into fresh
seed wallets through Relay over days, with random amounts, gaps and counts, and other tabs then claim
the aged wallets. This brings all of it to montra-launcher (Elysium, chain 99901, HYPE).

The source design is pons-launcher `docs/superpowers/specs/2026-08-18-v4-seasoning-design.md`,
`2026-08-21-seasoned-wallet-handoff-design.md`, `2026-09-11-v4-funder-sweep-design.md`,
`2026-09-12-v4-seed-readiness-design.md`, and the code in pons-launcher `backend/src/v4`,
`backend/src/routes/v4.js`, `frontend/src/v4`. Where this document is silent, the pons code is the
reference. Where they differ, this document wins.

**The tab never buys, sells or touches a token.** It funds, ages, hands off and sweeps.

**What Relay does not hide.** Relay's public API lists the sender and recipient of every request.

## 1. Words

| Word | Meaning | Stored |
| --- | --- | --- |
| funder | a wallet with keystore role `funder`; pays for campaigns | keystore role |
| super-main | a funder flagged in the season store; pays splits, receives the sweep | store `superMains[]` |
| split source | a funder that is `funderId` of any `split` campaign, in any status | derived |
| seed | a wallet with keystore role `seed`; receives exactly one transfer, then sits | keystore role |
| claimed | a seed named by any `season` campaign's transfer, in any status, forever | derived |
| funded | the seed's transfer has `status: 'funded'`; `fundedAt` is when Relay reported the fill | derived |
| seasoned | a funded seed, `floor((now - fundedAt) / 1h) >= SEASONED_MIN_HOURS`, not withdrawn | derived |
| withdrawn | a seed set aside in store `withdrawn[]`; never offered for a claim; reversible | store |
| graduated | a seed another tab claimed: its role changed, an entry in store `graduated[]`; one-way | both |

Seeds are generated only, never imported. Funders may be generated or imported.

## 2. Differences from pons V4 (decided)

1. **Funded means Relay reported the fill.** A deposit that landed is `deposited`; the runner then
   asks Relay until it answers. `refund`: the money went back to the funder, the transfer records an
   attempt and is planned again. `failure` with a refund failure: the campaign halts.
2. **A retryable Relay quote refusal (429, 5xx, unreachable) is not a failure.** It uses no attempt
   and does not count toward the halt. The transfer is tried again after a backoff (60 s, doubling
   to at most 10 min, reset by any quote that answers).
3. **A dry run never funds.** A dry-run send ends `simulated`, never `funded`. A campaign records
   `dryRun`; it is never resumed in the other mode (409).
4. **Signed bytes are saved before they are sent**, through the existing sender (`ctx.sender`) with a
   persist callback that writes the step onto the transfer. After a crash the same bytes are resent,
   never signed again.
5. **No wallet cap for funders and seeds.** `MAX_WALLETS` stays for `bundle` and `dest`. A claim
   into another tab is refused when it would exceed that tab's cap.
6. **HYPE.** Default amount per seed 0.05-0.15 HYPE, six decimals. Amounts are stored as wei strings
   (`amountWei`) with a display string (`amount`).
7. **One Relay quote at a time for the whole tab**, spaced by the shared `quoteIntervalMs`
   (`backend/src/relay/client.js`): campaigns running side by side share Relay's per-IP limit.
8. **The funder sweep is a job** of the existing job runner (`jobs/sweep.js`, `jobs/relaySweep.js`),
   so it can be stopped and resumed and shows in Recent jobs.

## 3. Backend layout

```
backend/src/season/
  roles.js      the two role names and lookups; funders(ks), seeds(ks), assertSeasonRole
  rng.js        seeded PRNG (port of pons v4/rng.js)
  plan.js       params, feasibility, generation, cost (port of pons v4/plan.js, in wei)
  store.js      per-user file, atomic writes
  runner.js     the campaign runner: timers, sends, fill checks, failures, boot resume
  seasoned.js   availability and claim
  sweep.js      funder sweep planning and the busy check
backend/src/routes/season.js
```

Edits outside it, additive: `wallets/keystore.js` (`funder`, `seed` in `ROLES`; neither is a
singleton), `config.js` + `.env.example` (`SEASONED_MIN_HOURS`, default 24), `context.js`
(`ctx.season = { storeFor, runner }`), `server.js` (mount the routes; `runner.resumeAll()` at boot
after the chain check; never fatal), `jobs/sweep.js` and `jobs/relaySweep.js` (two optional options,
§8). Existing behaviour and tests of other tabs do not change.

The store file is `<DATA_DIR>/season/<user>.json`, written to a temp file and renamed, mode 0600. A
corrupt file is moved aside (`.corrupt-<ms>`) and an empty store used.

```
{ version: 1, campaigns: [], backups: [], graduated: [], withdrawn: [], superMains: [] }
```

**Campaign:** `id`, `name`, `kind` (`season` | `split`), `funderId`, `funderAddress`, `seed` (32
hex), `params`, `transfers[]`, `byDay[]` (`{ day, count, totalWei }`), `totalWei`, `dryRun`,
`status` (`running` | `paused` | `halted` | `complete` | `cancelled`), `createdAt`, `startedAt`,
`completedAt`, `haltedAt`, `haltReason`, `pausedAt`, `pauseReason`, `cancelledAt`,
`consecutiveFailures`.

**Transfer:** `id` (`"<day>-<n>"`, 1-based), `walletId`, `address`, `amountWei`, `amount`, `dueAt`
(ms), `day`, `status` (`pending` | `deposited` | `funded` | `abandoned` | `simulated`),
`attempts[]` (`{ at, error }`), `requestId`, `depositAddress`, `depositWei`, `quotedAt`, `step`
(`{ status, raw, hash, nonce }`, the sender's record of the deposit), `sentAt` (deposit mined),
`fundedAt`, `fillTxHashes`, `abandonedAt`.

`backups[]`: `{ at, walletIds[] }`. `graduated[]`: `{ id, address, to, at }`, newest first.
`withdrawn[]`, `superMains[]`: `{ id, address, at }`.

## 4. Planning (`plan.js`)

As pons `v4/plan.js`, with these parameters:

| Param | Default | Allowed |
| --- | --- | --- |
| `days` | 3 | 1-90 |
| `perDayMin` / `perDayMax` | 10 / 30 | 1-200, min <= max |
| `amountMin` / `amountMax` | `"0.05"` / `"0.15"` HYPE | decimal strings, six decimals, min > 0, min <= max |
| `gapMinMs` / `gapMaxMs` | 20 min / 4 h | 60 s - 24 h, min <= max |
| `promptStart` | false | splits use true |

Density (`perDayMax * gapMinMs <= 0.95 * 24 h`), feasibility (`days * perDayMin <= wallets <= days *
perDayMax`), the seeded generation (daily counts, shuffle, gaps with the 95 % shrink, offset,
six-decimal amounts, sorted by `dueAt`) are the pons algorithm unchanged. The same seed, params,
wallet list and `now` give the same plan.

Cost estimate: deposits + `RELAY_FEE_ESTIMATE` per transfer (0.0005 HYPE, a constant; Relay's fee on
Elysium is flat, about 0.000465) + gas per transfer (`GAS.hypeTransfer * 2 * maxFeePerGas`).

## 5. The runner (`runner.js`)

One timer per running campaign, aimed at the earliest transfer that needs work. All state is on
disk; the in-memory job holds only the timer and an in-flight flag. Its clock, timers, sleep and
fetch come from `ctx` so tests drive them.

A transfer **needs work** when it is `pending` (due at `dueAt`) or `deposited` (a fill check is due
at `checkAt`, 60 s after the last check).

Work on a `pending` transfer, in order:

1. A `step` that is `signed` or `sent` with its `raw` is resent with the same bytes
   (`ctx.sender.resend`). Nothing is quoted.
2. Otherwise: take the tab-wide quote slot (difference 7), ask Relay (`requestQuote`,
   `EXACT_OUTPUT`, funder to seed, refunds to the funder), check it with `depositOf` (fee limits
   `RELAY_MAX_FEE_BPS` / `RELAY_MAX_FEE_HYPE`).
3. Record `requestId`, `depositAddress`, `depositWei`, `quotedAt` on the transfer **before
   signing**.
4. Send through `ctx.sender.send({ wallet, tx, kind: 'transfer', persist })`; `persist` writes
   `transfer.step`.
5. Dry run: `status: 'simulated'`. Mined: `status: 'deposited'`, `sentAt`, then a fill check at once.

Fill check on a `deposited` transfer: `readStatus` + `verdictOf`. `success`: `status: 'funded'`,
`fundedAt = now`, `fillTxHashes`, `consecutiveFailures = 0`. `refund`: an attempt ("Relay refunded
the deposit"), the request and step are cleared, the transfer is `pending` again and re-slotted
(counts as a failure). `failure`: halt, naming the request id. `pending`: check again in 60 s.

Failures (anything thrown that is not a retryable quote refusal): append `{ at, error }` to
`attempts`. At 3 attempts the transfer is `abandoned`. Otherwise it stays `pending` with `dueAt =
now + a fresh gap` from the campaign's own range (seeded `"<seed>:retry:<id>:<n>"`). A step refused
before it left, or reverted, is cleared. A send whose outcome is unknown keeps its step, so the next
try resends the same bytes. `consecutiveFailures` counts failures in a row; at 3 the campaign is
`halted` with the last error.

Other rules, as pons: overdue transfers are re-slotted from now with fresh gaps, strictly
increasing, never a burst (on arm, resume and boot); a campaign with no `pending` or `deposited`
transfer left is `complete`; pause, cancel and halt during a send let the send finish and be
recorded; `safeHalt` never throws; every event goes to the activity log (kind `season`).

Invariants, enforced in the runner: a funder is in at most one `running` campaign (start, resume,
boot: at boot the earliest keeps it and the others are paused with a reason); a seed belongs to at
most one `season` campaign, ever (re-checked right before the campaign is created); a campaign is
never resumed in the other `DRY_RUN` mode; `resume` refuses `cancelled` and `complete`; `cancel` is
final and refuses `complete`.

Start guards, in order: name and seed present; kind valid; funder is a `funder`; params normalised;
wallet ids de-duplicated and of the right role (`seed` for a season, `funder` for a split; omitted
means every unclaimed seed, or every funder but the source); a split's source is not a target; a
season's seeds are unclaimed; **every target wallet has a key backup on record**; feasible; the plan
regenerated on the server from the seed and params; the funder's balance covers the cost estimate.

## 6. Splits and super-mains

A split is a campaign of `kind: 'split'`: a funder pays other funders through Relay with the same
runner. It claims nothing. The console's split parameters (pons `V4FundingPanel.jsx`): `days: 1`,
`perDayMin = perDayMax = targets`, gaps 4-8 min, `promptStart: true`, amount from "seed wallets each
funder will feed" (default 4) and "max HYPE per seed" (default the plan's `amountMax`): `perFunder =
n * seedMax + n * 0.001` (Relay fee and gas per seed), `amountMin = perFunder`, `amountMax =
perFunder * 1.18`. "Divide across super-mains" deals the targets round-robin and starts one split
per super-main, from the console.

Batch (`POST /season/campaigns/batch`): one season campaign per funder, `seedsPerFunder` unclaimed
seeds each. With `funderIds` omitted the server uses free funders that are not split sources; an
empty array is a 400. The console always sends its list.

## 7. Seasoned hand-off (`seasoned.js`)

`available(ks, store, now)`: seeds that are funded, aged `SEASONED_MIN_HOURS`, not withdrawn, most
aged first. `claim(ks, store, ids, { toRole, to })`: every id re-checked against `available`
(all-or-nothing), then `ks.setRole` and `recordGraduated`. Not reversible.

`POST /season/seasoned/claim { count, to }` with `to` `launch` (role `bundle`) or `transfer` (role
`dest`): takes the N most aged. Refused (400) if the target role would exceed `MAX_WALLETS`, naming
the room left. Returns `{ claimed, available, shortfall }`. The claimed wallets arrive holding their
seasoning HYPE.

## 8. Funder sweep

Destination: a funder flagged super-main. Sources: funders that are not super-mains and were never
recorded as a seed (claimed, withdrawn or graduated ids). **Seeds are never a source**; a request
naming any id that is not a funder is refused whole, before any chain read.

Busy: a funder is busy while a campaign in `running`, `paused` or `halted` has it as `funderId` or
still owes it a transfer (`pending` or `deposited`). Busy funders are skipped at preview, and
checked again right before each wallet's send.

`GET /season/sweep/preview?destinationId&route` returns `{ destination, route, wallets: [{
walletId, address, hype }], skipped: [{ walletId, address, hype, reason }] }` (balances as wei
strings). `POST /season/sweep { destinationId, route, walletIds, confirm: true }` creates a job of
type `sweep` with `data: { scope: 'season', sourceAddress, walletIds, tokens: [], relay }` and runs
`jobs/relaySweep.js` (`route: 'relay'`, the default) or `jobs/sweep.js` (`direct`). Both jobs gain
two optional options, used only here: `destination` (an address; when given it replaces the scope's
source) and `beforeWallet(walletId)` (async; a string it returns is the reason the wallet is skipped
and logged). The job is read and stopped through the existing `/transfer/sweep/:id` routes; resumed
through `POST /season/sweep/:id/resume` (the generic resume refuses the `season` scope).

## 9. Routes (`routes/season.js`, under `/api`, all need the API key)

| Route | Body / query | Returns |
| --- | --- | --- |
| GET `/season/wallets` | | `{ funders, seeds, planDefaults, minHours }` |
| POST `/season/wallets/generate` | `{ count (1-5000), role }` | wallets |
| POST `/season/wallets/import` (auth configured) | `{ privateKeys, role: 'funder' }` | wallets |
| DELETE `/season/wallets/:id` | | `{ removed, archived: true, address }`; refused if a live campaign pays from it or owes it |
| POST `/season/wallets/backup` (auth configured) | `{ confirm: true, walletIds?, fundersOnly?, minAgeDays?, includeFunders? }` | `{ exportedAt, chainId, count, wallets }`; records a backup for exactly the ids exported |
| POST `/season/funders/super-main`, `/clear` | `{ ids }` | `{ superMains }` |
| GET `/season/seasoned` | | `{ count, minHours, wallets, graduated, withdrawn }` |
| POST `/season/seasoned/withdraw`, `/restore` | `{ ids }` | `{ withdrawn, count }` |
| POST `/season/seasoned/claim` | `{ count, to }` | `{ claimed, available, shortfall }` |
| POST `/season/handoffs/keys` (auth configured) | `{ confirm: true, ids }` | `{ exportedAt, chainId, count, wallets, missing }`; live keystore, then the archive |
| GET `/season/campaigns` | | status views |
| GET `/season/campaigns/:id` | | the campaign, plus `armed`, `inFlight`, `nextDueAt` |
| POST `/season/campaigns/preview` | `{ kind?, funderId?, walletIds?, params?, seed? }` | `{ seed, params, walletIds, byDay, totalWei, cost, feasible }`; writes nothing |
| POST `/season/campaigns` | `{ name, seed, funderId, kind?, walletIds?, params }` | status view |
| POST `/season/campaigns/batch` | `{ params, seedsPerFunder, name?, funderIds? }` | `{ started, failed, unusedSeeds }` |
| POST `/season/campaigns/:id/pause`, `/resume`, `/cancel` | | status view |
| GET `/season/sweep/preview` | `destinationId`, `route?` | §8 |
| POST `/season/sweep` | §8 | `{ job }` |
| POST `/season/sweep/:id/resume` | | `{ job }` |

`funders[]`: `{ id, address, label, createdAt, hype (wei string or null), inCampaign, isSuperMain,
isSplitSource }`. `seeds[]`: `{ id, address, label, createdAt, claimed, backedUp, campaignId,
campaignName, transferStatus, amountWei, fundedAt, hoursSinceFunded }`. No seed balance is read.
Status view: `{ id, name, kind, status, dryRun, funderId, total, pending, deposited, funded,
abandoned, simulated, consecutiveFailures, nextDueAt, startedAt, completedAt, haltedAt, haltReason,
pausedAt, pauseReason, armed, inFlight, seed, params, createdAt }`. Backup wallet row: `{ id,
address, label, role, createdAt, privateKey, fundedAt, daysSinceFunded }`. Season routes only ever
touch `funder` and `seed` wallets.

## 10. Console (`frontend/src/season/`)

A third tab, **Season**, ported from pons `frontend/src/v4` and restyled with this console's
classes. Steps: 1 funding wallets (generate, import, super-main flag, split and divide, exports), 2
seed wallets (generate, backup, the readiness table Ready / Not ready yet + status / Withdrawn,
withdraw and restore, the handed-off record), 3 plan (form, preview, start one, start on N
funders), 4 watch (a card per campaign: counts, staleness line, halt or pause reason, pause, resume,
cancel, the per-day schedule), 5 sweep funders to a super-main (route, preview with untickable rows
and the skipped table, the job).

Readiness is judged on the client clock from `fundedAt` against the server's `minHours`. Statuses:
`ready`, `aging · Nh left`, `failed · never funded` (abandoned), `not in a campaign`, `cancelled ·
never funded`, `campaign halted`, `campaign paused`, `waiting`, and new here `deposited · waiting for
Relay`. Exports need typing `EXPORT`; files are `{count}pcs-SEASON-{what}-{YYYY-MM-DD}.{json|xlsx}`
with the pons V4 naming rules. Polling: campaigns every 15 s and wallets every 60 s while any
campaign runs.

Claim buttons: the Launch tab's bundle wallets panel and the Transfer tab's destination panel each
get "Claim N seasoned" (count input, the number available from `GET /season/seasoned`).

## 11. Testing

Unit tests with fakes only (`test/helpers`): nothing reaches a chain or Relay. Plan: determinism,
feasibility, density, amounts. Runner: the happy path to `funded`; record before sign; resend of
saved bytes; refund re-plans; failure halts; the two failure counters; a 429 costs no attempt;
re-slotting; pause, resume, cancel during a send; boot resume with two campaigns on one funder; dry
run ends `simulated`; never resumed across modes. Routes: every start guard, the backup gate, batch
defaults, claim rules and the cap, withdraw and restore, seeds never sweepable, the busy check.
Frontend: the pure helpers.

**No live send is part of this work.** The first real campaign is the operator's, small.

## 12. Not included

Alerting when a campaign halts (the tab and the activity log show it). Multi-door funding.
