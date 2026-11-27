# montra-launcher: the launch console

**Date:** 2026-11-27
**Status:** approved in conversation (sections 1-3); sections 7-12 written for review
**Author:** Ivan + Claude

## 1. What this is

A server-hosted console that launches a token on **Montra** (montramarkets.xyz) on **Elysium** (chain 99901, a rollup settling to HyperEVM, gas paid in HYPE), and handles the operator's own wallets around that launch:

- the launch itself, with the creator's first buy inside the launch transaction, then paced buys from the operator's wallets;
- funding those wallets from the dev wallet;
- selling from them;
- sweeping them back.

It is a **curated copy** of `D:\projects\pons-launcher`. Code that is chain-agnostic (keystore, users, archive, auth, stores, UI shell) is copied in. Everything that talked to pons or Robinhood Chain is rewritten against Montra. Everything else stays behind. pons-launcher itself is untouched and kept as an archive. **Nothing in this repo may refer to pons, ponsfamily, Robinhood Chain, rhbond, chain 4663 or WETH**, and "ETH" as the gas token becomes "HYPE".

Research this design rests on, all read-only and dated 2026-11-27:

- [docs/research/launch-path.md](../../research/launch-path.md): the launch call, the address predictions, metadata upload, simulated gas.
- [docs/research/trading-and-sending.md](../../research/trading-and-sending.md): buys, sells, quoting, funding, sweeping, the send limits and the refusal codes.
- [docs/research/pons-launcher-port-map.md](../../research/pons-launcher-port-map.md): what each pons-launcher module does and how it ports.
- [docs/montra/llms-full.txt](../../montra/llms-full.txt) and [docs/montra/abis.json](../../montra/abis.json): Montra's docs and ABIs. "docs N" below means line N of the docs file.

### In scope (this spec)

- **Transfer page:** the dev wallet, the wallets, funding and the sweep.
- **Launch page:** the launch form, Preflight, LAUNCH + BUY, the result, selling, history and activity.
- **Platform:** multiple users, the API key, the server-only archive, `DRY_RUN`, and pm2 + nginx deployment.
- **Quote assets:** HYPE and the ERC-20 quotes Montra lists (MONTRA, wNVDAx and the others in the quote registry).

### Out of scope

- **Later phases**, each with its own spec:
  - creator-fee claiming and holder payouts (the `claim` / `distribute()` / buyback cycle from the fee-claim research);
  - the public take-profit sell page.
- **Declined, and never to be ported.** These pons-launcher parts exist to hide the link between the team's wallets from buyers' bundle and sybil checks:
  - Relay funding;
  - v3, v6 and v7 (the relay-chain distribution engines);
  - v4 (wallet seasoning) and its seasoned-wallet handoff;
  - v8.
  
  Funding here is direct and visible on chain.
- **Custom contracts** (a disperser, a distributor, a launcher contract). The Montra RPC refuses them (docs 2164-2173).
- **ERC-8021 builder codes.** They are off. The factory ignores them, and our own launches earn nothing from them.
- **Send paths other than the Montra RPC** (Alchemy, the Conduit node, posting to the inbox ourselves). They are untested, and need a live test the user has not approved.
- **Moving HYPE onto Elysium.** The operator deposits from HyperEVM by hand. The console only shows the rule.

## 2. Constraints that shape every part

1. **One send path.** Every transaction is sent to `https://rpc.montramarkets.xyz`, which carries only Montra's own transactions:
   - launches;
   - trades through Montra pools;
   - approvals;
   - transfers of HYPE, Montra tokens and listed quotes.
   
   It simulates every send first and refuses any that would revert (docs 2162, 2218). So **no buy can be sent until the launch is visible on chain**, and nothing can be pre-signed into the launch block.
2. **Send limits** (docs 2190-2240):
   - per connection / IP: 20 sends a minute and 6,000 a day;
   - per account: 10 a minute, 4 in flight, 600 non-trade sends a day;
   - approvals: 5 a minute per account and 10 a minute per connection;
   - plain transfers share a 40-a-minute lane across every Montra user;
   - 3 drops of an account's own doing in an hour bar that account for an hour.
   
   Reads are rate-limited too: 6,000 weight a minute per IP, and the RPC answers 429 under load.
3. **Gas fields.**
   - Every transaction is type 2, `chainId 99901`, `maxPriorityFeePerGas: 0`, `maxFeePerGas: 2 × latest baseFeePerGas` (never below 1.1×), with an explicit nonce and an explicit gas limit.
   - Tips are charged in full on Elysium.
   - ethers v6 must never fill fee fields: it falls back to a 1 gwei tip, which about triples the cost.
4. **Addresses are read live** from Montra's registry `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` at start-up and before each launch: the factory, lens, router, pool manager, quote registry and hooks. None are hard-coded.
5. **Plain EOAs only.** The dev wallet and every console wallet must have no code. Type-4 (EIP-7702) transactions are refused (`invalid`), and senders with code are refused (`contract-sender`).

## 3. Architecture

Same shape as pons-launcher: npm workspaces, a CommonJS Express backend, a React 19 + Vite console (ESM), and `shared/` for pure code both sides run. Node ≥ 20, ethers v6, tests on `node --test`. One pm2 process, never clustered, because two processes would assign the same nonces.

```
backend/
  server.js
  src/
    config.js                 env, validated at boot (section 10)
    montra/                   everything that knows Montra
      abi.js                  fragments from docs/montra/abis.json
      registry.js             live address book, refreshed before each launch
      rows.js                 the launch menu: configCount / getConfig / getModuleSet → rows by (quote, tier, window)
      quotes.js               quote registry: enabled quotes, decimals, currency order
      launch.js               build LaunchParams, predict token / poolId / splitter, simulate, decode TokenLaunched
      metadata.js             POST /api/metadata/image and /api/metadata (Montra's public API)
      trade.js                quoteExactIn, swapExactIn buy/sell, approvals, cumulative burst quoting
      antisnipe.js            buyFeeSchedule / buyEffectiveTotalFee, window end time
      errors.js               Montra refusal codes and revert selectors → operator messages
    send/                     the only code that signs or broadcasts
      fees.js                 type-2 fields from the latest base fee
      scheduler.js            global pacing for every send from this process
      sender.js               sign → send → reconcile → receipt, per account, serial
      receipts.js             batched receipt polling within the read budget
      dryrun.js               DRY_RUN guard: refuses eth_sendRawTransaction outright
    jobs/                     server-held, persisted, resumable money jobs
      store.js                job records on disk (atomic writes)
      fund.js  sweep.js  launch.js  sell.js
    wallets/  keystore.js (copied)  archive (copied)  balances.js
    users/    users.js (copied)
    middleware/ auth.js (copied)
    store/    activity.js  history.js (copied, trimmed)
    routes/   health.js  montra.js  wallets.js  transfer.js  launch.js  sell.js
  scripts/    user.js  archive.js (copied)   check-live.js (read-only live checks)
frontend/src/
  App.jsx                     shell, sidebar with two pages, health banner
  pages/TransferPage.jsx  pages/LaunchPage.jsx
  components/                 copied shell pieces (Section, Step, Sequence, Modal, Toaster, Address, ThemeToggle,
                              BackupControls, LogoField) + new DevWalletPanel, WalletsPanel, FundPanel, SweepPanel,
                              LaunchForm, PreflightPlan, LaunchResult, SellPanel, HistoryPanel, ActivityPanel
shared/                       inputLimits.js  feeRoute.js  units.js  supplyShare.js   (no imports; must load in a browser)
deploy/                       nginx.conf (placeholder host), ecosystem.config.js
docs/                         montra/, research/, superpowers/
```

**Unit boundaries.**
- `montra/` builds calldata and reads state, and never signs.
- `send/` signs and broadcasts, and knows nothing about Montra beyond the refusal codes.
- `jobs/` sequences steps and persists progress.
- Routes only validate input and start or poll jobs.

Each unit is testable alone against a fake RPC.

**Wallet roles.** `dev`, one per user, and `bundle`, at most `MAX_WALLETS`, default 25. No other roles exist.

## 4. Launch page: the launch flow

### The form

- **Token details:** name, symbol, logo, description and links. Limits come from `shared/inputLimits.js`: name ≤ 48 characters, symbol ≤ 16, description ≤ 600 characters and 1,200 bytes, links ≤ 256 characters and 512 bytes, image ≤ 2 MB as PNG, JPEG, WebP or GIF, at least 64×64.
- **Market:** the quote asset, fee tier (1/2/3/5/10%) and anti-snipe window. These are not separate on-chain fields. Together they select one enabled row of the menu (`configId`), read live, and row ids are irregular across quotes.
- **Supply:** the default supply, or a whole number of tokens between 1e9 and 1e15.
- **Fee route:**
  - the dev wallet (`[]`);
  - another address (`[X]/[10000]`);
  - holders (`[0x…01]/[10000]`);
  - or a split of 2-4 slots summing to 10,000, which may include HOLDERS.
  
  `shared/feeRoute.js` refuses the zero address, `0x…dEaD`, duplicates and zero shares. The server also refuses any address with code and any Montra system contract. A split or HOLDERS locks the fee for good, so the form warns before it allows one.
- **Creator's first buy:** an amount in the quote. It is capped by `FIRST_BUY_MAX_SUPPLY_PCT` (default 10% of supply), because the contract has no cap.
- **Wallet buys:** an amount for each selected `bundle` wallet.

### Preflight (POST /api/launch/preflight)

Preflight signs nothing and broadcasts nothing. It returns a plan.

1. **Read live state:**
   - the registry;
   - `launchEnabled`, `launchFee`;
   - the row (`getConfig` + `getModuleSet`), which must be enabled and have the requested quote, tier and window;
   - `QuoteRegistry.isEnabled(quote)`;
   - the RPC `/health` (`sends.enabled`, no `reason`);
   - the latest base fee.
2. **Check the wallets:**
   - the dev wallet has no code;
   - its pending nonce;
   - its balance covers launch fee + first buy + gas;
   - on an ERC-20 row, its quote balance and its allowance to the factory;
   - each buying wallet's HYPE (gas) and quote balance, and on an ERC-20 row its quote allowance to LaunchRouter.
3. **Validate** the form with the shared validators, then the server-only checks.
4. **Metadata.** Upload the logo (`POST /api/metadata/image`), then the document (`POST /api/metadata`), unless this exact input was already uploaded: the URIs are content hashes, so identical input gives an identical URI, and they're cached per job. This is the only outside write, and it's rate-limited by Montra to 20 images and 30 documents an hour per IP.
5. **Salt and predictions.** Generate a 32-byte salt and persist it in the job record. Predict the token (`predictTokenAddress(dev, salt, row)`, checked against the local CREATE2 derivation), the poolId and, for a split, the splitter. Assert the predicted token has no code.
6. **First buy.** Quote it by simulating with `firstBuyMinOut = MaxUint256` and decoding `FirstBuySlippage(received, …)`. Then `minOut = received × 99 / 100`.
7. **Simulate the launch** with `eth_call` from the dev wallet with the exact value. It must return exactly the predicted `(token, poolId)`. Gas limit = `eth_estimateGas × 1.3`.
8. **Plan the wallet buys.** On a row with no window, wallet k's tokens are `firstBuyOut(a + S_k) − firstBuyOut(a + S_{k−1})`, where a is the first buy and S_k is the cumulative wallet buys. Measured within 1 wei. On a row with a window, the buys are planned for when the window ends and priced at the full pool fee.
9. **Return the plan:**
   - the row;
   - the predicted addresses;
   - first-buy tokens;
   - each wallet's amount, tokens and % of supply, plus the team total;
   - the cost in HYPE;
   - the time estimate;
   - every warning.

### LAUNCH + BUY (POST /api/launch)

The request needs the armed switch and a confirm, as in pons-launcher. It runs as one server-held job.

1. **Refresh and send.** Re-run Preflight's reads. If any value used in the plan changed, stop and show the change. On an ERC-20 row, first send the dev's `approve(factory, firstBuy)` and wait for it to land.
2. **Sign and send the launch.** Persist the signed raw transaction, its nonce and its hash in the job before sending.
3. **Reconcile on doubt.** On `not-posted`, a timeout or a lost reply, check `eth_getCode(predictedToken)` and the nonce first, then resend the identical bytes. A duplicate can only revert `FailedDeployment`; it can never create a second token.
4. **Confirm.** Wait for the receipt, then decode `TokenLaunched` (and `PoolManager.Initialize` for the pool key). Assert it matches the predictions and that the hook is known (`registry.isKnownHook`). Record the token, poolId, key, block, block time, `firstBuyIn`, `firstBuyOut` and the splitter.
5. **Anti-snipe window.** If the row has a window, wait until the latest block time ≥ the window's `endsAt`, with a countdown in the UI. There is no option to buy inside the window, where a buy keeps about 1% of its tokens.
6. **Wallet buys.**
   - Quote S_1…S_n at one block.
   - `minOut_k = (quote(S_k) − quote(S_{k−1})) × (1 − slippage)`.
   - Send through the scheduler, one at a time per wallet: about 18 a minute in total, so 25 wallets take about 75 s.
   - A buy refused for a stale minimum (`TooLittleReceived`) is re-quoted and re-signed at the same nonce.
   - A HYPE buy sets `value = amountIn` exactly. An ERC-20 buy sets `value = 0`.
7. **Sell approvals.** After each buy lands, that wallet sends `approve(router, MaxUint256)` for the new token, so Sell is ready. On by default, toggleable.
8. **Result.** For each wallet: status, tokens, transaction hash and % of supply, plus the team's total share. Written to history.

## 5. Transfer page: funding and sweep

### Dev wallet and wallets

- Generate or import the dev wallet (one per user) and the `bundle` wallets (up to `MAX_WALLETS`).
- Label them, back them up (keys exported only with a confirm, and logged), and delete them. A deleted key moves to the server-only archive.
- Balances shown: HYPE, the chosen quote and the current token.
- An info box gives the funding rule: deposit HYPE to Elysium from a **plain** HyperEVM wallet (it arrives in 6-44 s). Never deposit from a contract or a 7702-delegated wallet; docs 114 says those funds are credited to an address no key controls.

### Fund (POST /api/transfer/fund, a server-held job)

- **Targets:** per wallet, a HYPE amount and, on an ERC-20 quote, a quote amount. The mode is either "send exactly" or "top up to", which sends only the difference.
- **What it sends:** direct transfers from the dev wallet only. A HYPE transfer is exactly 21,000 gas. A quote transfer is `transfer(wallet, amount)`, gas estimated each time (about 44-61k).
- **One-time quote approval.** On an ERC-20 quote, after a wallet's funding lands, that wallet sends `approve(router, MaxUint256)` for the quote, so its launch-time buy needs no extra send.
- **Idempotent.** Before each transfer the job re-reads the target's balance and its own ledger of sent hashes. A stopped or restarted run never pays anyone twice.
- **Pacing:**
  - the dev wallet sends one at a time, about one every 6.5 s;
  - all plain transfers from this process stay at ≤ 10 a minute, below the shared 40-a-minute lane;
  - 25 wallets take about 3 minutes;
  - the page shows the dev wallet's remaining 600-a-day non-trade budget.
- **Controls:** start, stop, resume, poll. The browser can close while the job runs.

### Sweep (POST /api/transfer/sweep, a server-held job)

- **Order per selected wallet:**
  1. the launched token, if any (`transfer(dev, balance)`);
  2. the quote token, if any;
  3. HYPE, last, only once nothing else from that wallet is pending.
- **HYPE amount:** `balance − 21,000 × maxFee`, with `maxFee ≥ 1.1 × base`, at 21,000 gas. This takes the balance to about zero; +1 wei fails the RPC's up-front check.
- **Pacing:** the same scheduler, at about 18 a minute in total. Each wallet sends from its own account.

## 6. Selling (Launch page; POST /api/sell, a server-held job)

- **Choice:** select wallets and a percentage. 100% sells the exact on-chain `balanceOf` at the latest block; there is no "max" sentinel.
- **Approval:** the wallet needs `approve(router, MaxUint256)` for the token. It's normally already done after its buy, otherwise sent first, at ≤ 9 approvals a minute.
- **The sell:** `swapExactIn` token → quote, with `zeroForOne = !quoteIsCurrency0`, quoted at the latest block, `minOut = quote × (1 − slippage)`, `deadline = latest block time + 20 s`.
  - **Proceeds:** paid to the dev wallet by default, so selling doubles as sweeping. A toggle keeps them in each wallet.
  - **Value:** always 0 on sells.
- **Fees:** sells pay only the pool's fee. The anti-snipe window affects buys only.
- **Result:** for each wallet, its status, the amount received and its transaction.

## 7. The send layer

The only code that signs or broadcasts.

- **`send/fees.js`.** Returns `{ type: 2, chainId: 99901, maxPriorityFeePerGas: 0n, maxFeePerGas }` from the latest block's base fee. Every transaction object is built complete, so ethers' fee population never runs.
- **`send/scheduler.js`.** One instance per process, shared by every job and user.
  - At most 18 sends in any rolling 60 s, at least 3.1 s apart.
  - At most 9 approvals a minute.
  - At most 10 plain transfers a minute.
  - At most 60 attempts a minute, retries included.
  - It hands out send slots in FIFO order, with the launch's wallet buys ahead of funding and sweeps.
- **`send/sender.js`, per account.**
  - **Serial per account:** the next transaction only after the previous one has a receipt. There is no pipelining.
  - **Nonce:** a local tracker seeded from the pending nonce and reconciled against the chain after every receipt or refusal. Whether the Montra RPC's pending nonce includes its own queued sends is unverified, so the local tracker is authoritative and the chain is the check.
  - **Persist before sending:** the signed bytes and hash are written to the job record before `eth_sendRawTransaction`, so a restart can reconcile.
- **Refusal handling**, keyed on the error's `data.montra` (docs 2220-2239):

| `data.montra` | Action |
| --- | --- |
| `limit`, `busy`, `nodes`, `in-flight`, `budget`, `paused`, `all-low-minute` | wait `retryAfter` seconds; check `/health` `sends.reason` |
| `nonce-low`, `nonce-high` | use the returned `next` |
| `nonce-pending` | never resend at that nonce |
| `nonce-blocked` | re-sign at `next` (the earlier send was dropped) |
| `not-posted` | reconcile (receipt, nonce, and predicted code for a launch) before anything else; then resend the identical bytes |
| `fee-low` | raise `maxFeePerGas` to `need`, re-sign at the same nonce |
| `funds` | stop the job and ask for a top-up |
| `scope`, `invalid`, `contract-sender` | permanent; stop the job and report (a bug or a wrong wallet) |
| `barred` | stop that account for 1 h and alert |
| revert data | decode by selector from `abis.json` (`PoolNotInitialized`, `TooLittleReceived`, `Expired`, `IncorrectValue`, `FailedDeployment`, …) |

- **`montra_sendStatus`** returns null in practice. It is never relied on. Receipts and nonces are the truth.
- **`send/receipts.js`** polls receipts in batches of ≤ 50 calls, every 750 ms while any are pending, within the read budget.
- **Reads** go to the Montra RPC with 429 backoff, or to `READ_RPC_URL` if one is set. Sends always go to `SEND_RPC_URL` (default: the Montra RPC).
- **`send/dryrun.js`.** With `DRY_RUN=true`, the default, `eth_sendRawTransaction` throws before any network call. Jobs run end to end against simulations and report what they would have sent.

## 8. Persistence

- **Keystore:** copied unchanged. AES-256-GCM under a scrypt-derived key, file mode `0600`, and it fails closed on a wrong passphrase. Per-user files.
- **Archive:** copied unchanged. Server-only, no HTTP route, with `npm run archive:*` commands. It keeps 100 per user and evicts the oldest.
- **Users:** copied. The key is the identity, managed with `npm run user:add|list|remove`.
- **Job records** (`data/jobs/<user>/<id>.json`, atomic write-then-rename). They hold:
  - the inputs;
  - the plan;
  - the salt and predictions;
  - each step's status;
  - every signed transaction's bytes, nonce and hash.
  
  On boot, unfinished jobs are reconciled, never blindly resumed: each pending hash is checked, then the job waits for the operator's Resume. Only one money job per account runs at a time.
- **History and activity:** copied and trimmed: launches, funding, sells, sweeps and wallet changes.

## 9. API (all under `/api`; mutating routes need the API key)

```
GET    /health                    dry-run, chain, registry addresses, RPC /health summary
GET    /montra/menu               quotes × tiers × windows → row ids (read live, cached 60 s)
GET    /wallets                   addresses, roles, HYPE / quote / token balances (never keys)
POST   /wallets/generate|import   { count|privateKeys[], label, role }
DELETE /wallets/:id               archives the key
POST   /wallets/export|backup     { confirm: true, … }  — logged
POST   /transfer/fund             start; GET /transfer/fund/:id poll; POST …/:id/stop|resume
POST   /transfer/sweep            start; GET /transfer/sweep/:id poll; POST …/:id/stop|resume
POST   /launch/preflight          plan, sends nothing
POST   /launch                    { planId, confirm: true } start; GET /launch/:id poll; POST …/:id/resume
POST   /sell                      start; GET /sell/:id poll; POST …/:id/stop|resume
GET    /launches                  history
GET    /activity                  activity log
```

Signed transactions never leave the server.

## 10. Configuration (`backend/.env.example`)

| Env | Default | Meaning |
| --- | --- | --- |
| `DRY_RUN` | `true` | simulate everything, broadcast nothing |
| `PORT` / `HOST` | `3100` / `127.0.0.1` | keep loopback in production |
| `CHAIN_ID` | `99901` | checked against the RPC at boot |
| `SEND_RPC_URL` | `https://rpc.montramarkets.xyz` | the only send path |
| `READ_RPC_URL` | *(same)* | optional separate read endpoint |
| `MONTRA_API_URL` | `https://api.montramarkets.xyz` | metadata upload (logo and document) |
| `MONTRA_REGISTRY` | `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` | the live address book |
| `KEYSTORE_PASSPHRASE` | *(none)* | required to store any wallet |
| `API_KEY` | *(none)* | required on mutating routes |
| `MAX_WALLETS` | `25` | bundle wallets per user |
| `FIRST_BUY_MAX_SUPPLY_PCT` | `10` | console cap on the creator's first buy |
| `DEFAULT_SLIPPAGE_BPS` | `100` | wallet buys and sells |
| `SEND_PER_MIN` / `SEND_GAP_MS` | `18` / `3100` | scheduler pacing |

`DRY_RUN=false` refuses to start without `KEYSTORE_PASSPHRASE` and `API_KEY`. Boot checks that the RPC's chain id is 99901 and that the registry answers.

## 11. Error handling, in short

- Every refusal and revert reaches the operator as one plain sentence, from `montra/errors.js`, plus the raw code.
- A job that hits a permanent error stops and keeps its state.
- A job that hits a transient one waits `retryAfter` and continues.
- The UI shows the RPC's health and breaker state in a banner, so a Montra outage is never mistaken for a console bug.

## 12. Testing and safety

- **Ported tests.** The tests of the copied modules (keystore, archive, users, auth, stores) port with them.
- **New unit tests against a fake RPC, for every unit:**
  - LaunchParams encoding;
  - the predictions, against real vectors (LiquidV `0xd126…` from its launch transaction, and HUNG's splitter);
  - row selection;
  - the fee-route and input-limit validators;
  - cumulative burst quoting;
  - fee fields: always type 2, tip 0, never ethers-populated;
  - scheduler pacing under a fake clock;
  - every refusal code's action in `sender.js`;
  - reconcile on `not-posted`;
  - sweep arithmetic;
  - funding resume without double payment;
  - job reconcile on boot.
- **A guard test** asserts that with `DRY_RUN=true` nothing reaches `eth_sendRawTransaction`.
- **A rebrand test** greps all code and config (everything outside `docs/`, which records the port's history) for `pons`, `ponsfamily`, `Robinhood`, `rhbond`, `4663` and `WETH`, case-insensitive, and fails on any hit.
- **`npm run check:live`** is opt-in and read-only. It reads the registry and menu, simulates a launch with `eth_call` from a funded EOA, and quotes a live pool. Its RPC client refuses send and sign methods.
- **No live sends during the build.** The first real transaction is a tiny live launch: a 1% tier, a small first buy, 1-2 wallet buys of a few cents (about $0.05 of gas in all). It happens only after the user explicitly approves it. It also settles the carriage questions the research could only answer from the docs.

## 13. Deployment

- pm2 app `montra-launcher`: one fork-mode instance, `backend/server.js`.
- `deploy/nginx.conf`: TLS + basic auth, proxying to `127.0.0.1:3100`, with the hostname left as a placeholder for the operator.
- `npm run build` emits `frontend/dist`, which the backend serves: one origin, no CORS.
- `data/` and `.env` are gitignored. **No keystore, archive or `.env` from pons-launcher is ever copied in.**

## 14. Open items (unverified until the first approved live test)

- Whether the Montra RPC carries each step as the docs say: a launch, an ERC-20-row launch with an allowance, buys, approvals, sells, transfers, sweeps.
- Whether the RPC's pending nonce counts its own queued sends.
- How the RPC's undocumented `direct` route and its circuit breaker behave under our pacing.
