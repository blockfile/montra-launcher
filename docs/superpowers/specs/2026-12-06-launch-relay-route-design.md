# Relay route for the Launch tab's fund and sweep

**Date:** 2026-12-06
**Status:** approved by the operator ("Direct / Relay toggle"; "Add Direct / Relay toggle to the sweep"; "okay go build").

## Why

The Launch tab funds its bundle wallets straight from the dev wallet, and sweeps them straight
back. Both are plain transfers, so the chain shows the dev wallet paying every bundle wallet and
every bundle wallet paying the dev wallet. The operator wants the option pons-launcher's V2 tab
had: fund through Relay, so a Relay solver, not the dev wallet, is the on-chain funder. A direct
sweep would draw the same link afterwards, so the sweep gets the same choice.

This is the first of three sub-projects that bring pons-launcher's V2-V8 to Montra. The other two
(a relay-chain tab, a seasoning tab) have their own specs.

**What it does not hide.** Relay's public API lists the sender (`user`) and the `recipient` of
every request. The link is kept off the chain only.

## 1. Route

Step 3 (Fund) and step 7 (Sweep) on the Launch tab each get a **Route**: `direct` (the default,
today's behaviour) or `relay`. The Transfer tab does not change: its send stays Relay-only and its
sweep stays direct.

- `POST /transfer/fund` and `POST /transfer/sweep` take an optional `route`. Anything but
  `"direct"` or `"relay"` is a 400.
- **Fund.** Launch scope: missing means `direct`. Transfer scope: missing means `relay`, and
  `direct` is a 400 (it has no direct send).
- **Sweep.** Launch scope: missing means `direct`. Transfer scope: missing means `direct`, and
  `relay` is a 400 for now.
- The job records what it was started with: `data.relay` (fund, as today) and `data.relay` (sweep,
  new). **Resume follows the record, never the request.**

## 2. Fund through Relay (launch scope)

The existing job (`jobs/relayFund.js`) runs with the dev wallet as source and the bundle wallets
as targets. Nothing in it changes: Exact and Top up, the request recorded before signing, the wait
for Relay's fill, the refund and failure rules.

- **HYPE quote only.** With an ERC-20 quote the request is a 400: the quote token would have to be
  sent directly, which shows the link anyway. The console disables the option and says why.
- No router approval is sent (`approveQuote` is false): only an ERC-20 quote needs one.
- `assertNoUnfinishedRelay` runs for a launch-scope Relay fund exactly as for the Transfer tab's.

## 3. Sweep through Relay (`jobs/relaySweep.js`, new)

`job.data = { scope, sourceAddress, walletIds, tokens, relay: true, relayResults }`. For each
wallet, in order:

1. **Tokens, if any were asked for**, exactly as `jobs/sweep.js` does: a direct transfer to the
   source, keys `token:<token>:<id>`.
2. **Amount.** Read the wallet's HYPE balance and the fee fields. `amount = balance -
   2 * gasLimit * maxFeePerGas` with `gasLimit = GAS.hypeTransfer`: twice the gas is kept back, so the fixed
   amount still fits if the fee has risen by the time it is signed. If `amount <=
   RELAY_SWEEP_MIN_HYPE` (default 0.002) the wallet is **dust**: recorded `status: 'dust'`,
   logged with its balance, and skipped. Dust never fails the job.
3. **Quote** Relay: Elysium to Elysium, HYPE to HYPE, `EXACT_INPUT`, `amount`, `user` = the
   wallet, `recipient` = the source, `refundTo` = the wallet, `useDepositAddress`, `strict`.
4. **Check the deposit before signing** (`sweepDepositOf`): a deposit step with a request id and a
   deposit address; on this chain; from the wallet; to the deposit address; no calldata; value
   exactly `amount`; quoted recipient is the source; the amount to arrive is positive and
   `amount - out` is at most `max(amount * RELAY_MAX_FEE_BPS, RELAY_MAX_FEE_HYPE)`. A fee above
   the limit makes the wallet dust (`status: 'dust'`, with the fee), not a failure. Any other
   mismatch fails the job. Relay's gas limit is ignored: the deposit is signed with
   `GAS.hypeTransfer`, the limit the amount was computed for.
5. **Record** the request (`requestId`, `depositAddress`, `amountWei`, `outWei`, `quotedAt`,
   `status: 'quoted'`) on the job **before signing**.
6. **Send** the deposit through `runStep`, key `hype:<id>`, kind `transfer`. The value is fixed at
   the quoted amount. If the fee fields rose so the balance no longer covers `amount + gas`, the
   step refuses and the job fails; Resume re-plans that wallet from its balance (nothing was
   signed).
7. **Wait** for Relay's verdict, as the fund job does. `success` records the fill. `refund` records
   it and carries on: the refund went back to the wallet, the job ends failed naming every
   refunded wallet, and a new sweep collects it. `failure` (refund failed too) fails the job at
   once with the request id. A wait that runs out fails the job; Resume checks again.

**Pacing.** One quote per wallet, `RELAY_QUOTE_GAP_MS` apart and at most `RELAY_WALLETS_PER_MIN` a
minute, counted from the quote times on the job's records, as in the fund job.

**Resume.** A `hype:<id>` step that is mined, dropped, or signed/sent with its bytes is never
re-planned: `runStep` settles it, and the job then waits for the recorded request. A wallet
recorded `success`, `refund`, `failure` or `dust` is not touched again.

**Dry run.** The quote is asked and checked, the step is signed and not sent, no fill is awaited;
the record is `status: 'dry-run'`.

**No double-sweep guard is needed.** A wallet whose deposit landed holds about zero, so a second
sweep finds dust. A refund returns to the wallet that paid.

The job names its source and wallets through the scope, like `jobs/sweep.js`, so the Transfer tab
can use it later by lifting the 400 in §1.

## 4. Shared Relay client (`backend/src/relay/client.js`, new)

Moved out of `jobs/relayFund.js`, unchanged in behaviour, as a commit of its own: `NATIVE`,
`requestQuote` (now taking `tradeType` and `refundTo`, defaulting to today's values), `depositOf`,
`readStatus`, `verdictOf`, and the quote pacing as `paceQuotes`. It gains `sweepDepositOf` in the
sweep commit. `jobs/relayFund.js` keeps exporting `_private` so its tests do not change.

## 5. Console

- `lib/scopes.js` says which routes a scope offers: launch fund `direct|relay` and sweep
  `direct|relay`; transfer fund `relay`, sweep `direct`.
- **FundPanel (launch):** a Route row, `Direct` / `Through Relay`. Relay is disabled with a hint
  when the quote is an ERC-20. Under Relay the copy follows the Transfer tab's (deposit per wallet,
  fee on top, about 4 wallets a minute), the quote column is not sent, and the confirm dialog
  names the route. The request sends `route`.
- **SweepPanel (launch):** the same Route row. Under Relay the token and quote boxes start
  unticked with a hint that a direct token transfer shows the link; the lede and the confirm
  dialog say that dust is skipped. The request sends `route`.
- The job table needs no change: the steps keep the keys `hype:<id>` and `token:<token>:<id>`.

## 6. Configuration

One new key, `RELAY_SWEEP_MIN_HYPE` (default `0.002`): a wallet with less than this to send is
left as dust. Documented in `backend/.env.example` and the README.

## 7. Testing

Unit tests with the existing fake chain, fake fetch and clocks; nothing reaches a chain or Relay.

- `relay/client`: `sweepDepositOf` accepts a good quote and refuses each mismatch; a fee above the
  limit is reported as dust, not thrown.
- `relaySweep`: the happy path over two wallets; dust by balance; dust by fee; tokens first;
  refund carries on and fails at the end; failure stops; a wait that runs out fails and Resume
  finishes it; Resume after a landed deposit never re-quotes; stop; dry run; pacing.
- Routes: launch fund `route: relay` runs the Relay job and records `relay: true`; an ERC-20 quote
  is a 400; transfer fund `route: direct` is a 400; launch sweep `route: relay` runs the Relay
  sweep; transfer sweep `route: relay` is a 400; an unknown route is a 400; resume follows the
  record.
- Frontend: the route table in `lib/scopes.js`.

**No live send is part of this work.** The first live run is the operator's, small, per the
README.
