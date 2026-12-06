# Launch-tab Relay route Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Launch tab's Fund and Sweep steps can go through Relay instead of direct transfers.

**Architecture:** The Relay HTTP pieces move from `jobs/relayFund.js` into `relay/client.js`. The fund route lets the launch scope pick the existing Relay fund job. A new `jobs/relaySweep.js` sweeps each wallet's HYPE through a Relay deposit address. The console gets a Route radio on both panels.

**Tech Stack:** Node (CommonJS, `node --test`), ethers v6, Express; React + Vite.

**Spec:** `docs/superpowers/specs/2026-12-06-launch-relay-route-design.md`.

## Global Constraints

- Nothing in a test reaches a chain or Relay: use `test/helpers/fakeRpc`, `fakeFetch`, the fake senders in the existing job tests.
- No live send is made as part of this work. `DRY_RUN` stays the default.
- Missing `route` keeps today's behaviour in both scopes. Resume follows the saved job, never the request.
- Relay is HYPE only. Fee limits are `RELAY_MAX_FEE_BPS` / `RELAY_MAX_FEE_HYPE`; the new key is `RELAY_SWEEP_MIN_HYPE` (default `0.002`).
- Step keys stay `hype:<walletId>` and `token:<token>:<walletId>`.
- Run from `D:\projects\montra-launcher`: `npm test --workspace backend`, `npm test --workspace frontend`, `npm run build`.

---

### Task 1: Extract the Relay client

**Files:** Create `backend/src/relay/client.js`. Modify `backend/src/jobs/relayFund.js`.

**Produces:** `{ NATIVE, requestQuote(ctx, { from, recipient, amountWei, tradeType = 'EXACT_OUTPUT', refundTo = from }), depositOf(quote, { source, recipient, amountWei, chainId, maxFeeBps, maxFeeWei }), readStatus(ctx, requestId), verdictOf(status), paceQuotes(ctx, handle, { first }) }`. `paceQuotes` waits `relayQuoteGapMs` unless `first`, then until fewer than `relayWalletsPerMin` records on `job.data.relayResults` have a `quotedAt` in the last minute.

- [ ] Move the functions verbatim; `relayFund.js` imports them and keeps `_private: { requestQuote, depositOf, verdictOf }`.
- [ ] `npm test --workspace backend` passes with `relayFund.test.js` unchanged.
- [ ] Commit: `refactor(relay): the Relay client moves out of the fund job`.

### Task 2: `sweepDepositOf` and the dust floor

**Files:** Modify `backend/src/relay/client.js`, `backend/src/config.js`, `backend/.env.example`. Create `backend/src/relay/client.test.js`. Modify `backend/src/config.test.js` if it lists every key.

**Produces:** `sweepDepositOf(quote, { wallet, recipient, amountWei, chainId, maxFeeBps, maxFeeWei })` returns `{ tx: { to, data: '0x', value: amountWei, gasLimit: GAS.hypeTransfer }, requestId, depositAddress, outWei }` or `{ dust: true, feeWei, allowedWei }` when `amountWei - out` is above the limit; throws on every other mismatch (no deposit step, no request id, no deposit address, wrong chain, sender not the wallet, `to` not the deposit address, calldata, value not `amountWei`, recipient not `recipient`, `out <= 0`). `config.relaySweepMinWei` from `RELAY_SWEEP_MIN_HYPE` (default `0.002`).

- [ ] Tests first: one accepting case (v2 and v3 shapes), one per refusal, the dust case, `requestQuote` sending `EXACT_INPUT` and `refundTo`.
- [ ] Implement; tests pass.
- [ ] Commit: `feat(relay): check a sweep deposit before it is signed`.

### Task 3: The Relay sweep job

**Files:** Create `backend/src/jobs/relaySweep.js`, `backend/src/jobs/relaySweep.test.js`.

**Consumes:** Task 1 and 2's exports; `runStep`, `feeFields`, `buildTransfer`, `GAS`, `jobSource`.

**Produces:** `runRelaySweep(ctx, handle, { keystore, scope = SCOPES.launch })`. Records on `job.data.relayResults[walletId]`: `{ walletId, address, amountWei, outWei, requestId, depositAddress, quotedAt, hash, status }`, `status` one of `quoted | deposited | success | refund | failure | dust | dry-run`; dust records carry `balanceWei` and, when by fee, `feeWei`.

- [ ] Tests first (spec §7): two-wallet happy path with the exact quote body; dust by balance; dust by fee; tokens first; refund carries on and the job throws at the end naming the wallet; failure throws at once; a wait that runs out throws and a second run finishes without a new quote; a landed deposit is never re-quoted; stop; dry run; pacing gap.
- [ ] Implement; tests pass.
- [ ] Commit: `feat(sweep): sweep HYPE through Relay`.

### Task 4: Routes

**Files:** Modify `backend/src/routes/transfer.js`. Create `backend/src/routes/transfer.route.test.js`.

- [ ] Tests first: launch fund `route: 'relay'` creates a job with `relay: true` and `approveQuote: false`; with an ERC-20 quote 400; `route: 'bogus'` 400; transfer fund `route: 'direct'` 400; launch fund with no route stays direct; launch sweep `route: 'relay'` creates a job with `relay: true`; transfer sweep `route: 'relay'` 400; sweep resume of a `relay: true` job runs the Relay sweep.
- [ ] Implement `routeOf(scope, kind, value)`; fund uses it for `relay`; sweep stores `relay` and picks `runRelaySweep`; both resumes read `job.data.relay`.
- [ ] Commit: `feat(transfer): the launch scope can fund and sweep through Relay`.

### Task 5: Console

**Files:** Modify `frontend/src/lib/scopes.js`, `frontend/src/lib/scopes.test.js`, `frontend/src/components/FundPanel.jsx`, `frontend/src/components/SweepPanel.jsx`.

**Produces:** `SCOPES.<name>.routes = { fund: [...], sweep: [...] }`: launch `['direct','relay']` for both; transfer fund `['relay']`, sweep `['direct']`.

- [ ] Test the route table.
- [ ] FundPanel: Route row when the scope offers two; Relay disabled with a hint on an ERC-20 quote; Relay copy; body sends `route`; the quote column is not sent under Relay.
- [ ] SweepPanel: Route row; token boxes unticked by default under Relay with the hint; lede and dialog mention dust; body sends `route`.
- [ ] `npm test --workspace frontend` and `npm run build` pass.
- [ ] Commit: `feat(ui): a Direct / Relay route on the Launch tab's fund and sweep`.

### Task 6: Docs and the whole suite

**Files:** Modify `README.md`.

- [ ] README: the Launch tab's Route, the HYPE-only rule, dust, what Relay does not hide, `RELAY_SWEEP_MIN_HYPE`.
- [ ] `npm test` and `npm run build` from the root pass.
- [ ] Commit: `docs: the Launch tab's Relay route`.
