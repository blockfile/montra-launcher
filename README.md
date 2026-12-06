# montra-launcher

A console that launches a token on **Montra** (montramarkets.xyz) on **Elysium** (chain 99901, gas in HYPE), with the creator's first buy inside the launch transaction. It then buys, sells, funds and sweeps from your own wallets.

Design: `docs/superpowers/specs/2026-11-27-montra-launcher-console-design.md`.

**`DRY_RUN=true` is the default.** Nothing is broadcast until you set `DRY_RUN=false`.

## What it is

A Node backend and a React console, with two tabs:

- **Launch** holds the launch and the wallets it uses, in seven steps: the dev wallet (1), the bundle wallets, which you generate, import, export or delete (2), funding them from the dev wallet (3), the launch (4), its result (5), selling (6) and sweeping back into the dev wallet (7). Funding and sweeping go directly or through Relay (see [Relay route on the Launch tab](#relay-route-on-the-launch-tab)). For the launch you pick the token details, the quote asset, the fee tier and the anti-snipe window. Preflight simulates everything and shows the plan. You then arm it and press LAUNCH + BUY. The result panel follows the launch, the buys that come after it and the sells. History sits below it.
- **Transfer** is a separate tool with wallets of its own: one source wallet and destination wallets, apart from the Launch tab's dev and bundle wallets. It sends from the source to the destinations through Relay, one to many, and sweeps them back directly (see [Transfer tab](#transfer-tab)).

The server runs every launch, fund, sweep and sell as a job, and the console polls it. If the page is closed, the job carries on.

## The constraint

Montra's RPC (`https://rpc.montramarkets.xyz`) carries only Montra's own transactions: launches, trades through Montra pools, approvals and transfers of HYPE, Montra tokens and listed quotes. It simulates every send first and refuses one that would revert. Two things follow.

- **A wallet buy cannot be sent until the launch is visible on chain.** Nothing can ride in the launch block. The creator's first buy is inside the launch transaction; the wallet buys follow it, as fast as the limits below allow.
- **Sending is paced.** The limits are 20 sends a minute per IP, and 10 a minute and 4 in flight per account. Approvals are 5 a minute per account, and there are 600 non-trade sends a day per account. The console stays under them (defaults: `SEND_PER_MIN=18`, `SEND_GAP_MS=3100`, `APPROVALS_PER_MIN=9`, `TRANSFERS_PER_MIN=10`). So a launch with many wallets takes a few minutes, not one block.

Your own contracts, a disperser, or liquidity through a position manager cannot go through this RPC. This console does none of that.

## Quick start

```bash
npm install
cp backend/.env.example backend/.env
npm run dev          # API on 127.0.0.1:3100, Vite dev server for the UI
npm test             # backend and frontend tests
npm run check:live   # read-only checks against the real chain
```

`npm run check:live` only reads. It prints the chain id (99901), the RPC `/health`, the registry addresses, the menu (tiers, windows, enabled rows) and the quotes. Two optional flags:

- `-- --token 0x...` quotes a 0.01 HYPE buy on that token and prints its pool key.
- `-- --from 0x...` simulates a HYPE 1% launch with no first buy and prints its gas. Use a public funded address, never one whose key you hold. It only simulates: its RPC client refuses every send and sign method.

## Going live

1. In `backend/.env`, set `DRY_RUN=false`, `KEYSTORE_PASSPHRASE` and `API_KEY`. The server refuses to start live without an API key. Lose the passphrase and the wallet keys are gone.
2. Deposit HYPE to the dev wallet from a plain HyperEVM EOA (an ordinary address, not a contract).
3. On the Launch tab, step 3 (Fund the wallets). This sends HYPE (and the quote asset, if it is not HYPE) from the dev wallet to the bundle wallets.
4. Step 4 (Launch): Preflight, then arm, then LAUNCH + BUY.
5. Afterwards, sell in step 6 and sweep what is left back into the dev wallet in step 7, on the same tab.

### The first live run must be a tiny test

Do this once, before anything larger, and **only with the owner's go-ahead.** Use exactly:

- the **HYPE** quote;
- the **1%** tier;
- **no window**;
- a creator first buy of **0.001 HYPE**;
- **1-2 wallet buys** of **0.001 HYPE** each.

That costs about $0.05 of gas in all. Check the token, the buys and the sells on the result panel before you scale up.

## Safety

- `DRY_RUN` defaults to true. A dry run simulates and sends nothing.
- A job never resumes across `DRY_RUN` modes. A job started as a dry run is not continued live, and a live job is not continued as a dry run.
- No new money job starts while an earlier send may still land. If a send's outcome is unknown, the console waits for it to settle.
- The wallet buys carry a slippage limit (`DEFAULT_SLIPPAGE_BPS`, default 1%). The creator's first buy is capped at `FIRST_BUY_MAX_SUPPLY_PCT` (default 10%) of supply.
- Signed transactions never leave the server. The browser sends instructions; the server signs and sends.

### A wallet is blocked by an earlier send

**What the 409 means.** A fund, sweep, sell or launch is refused with a message like this:

> Job `<id>` has a `<kind>` from `<wallet>` that may still land or has not been recorded (tx `<hash>`). Resume that job first.

An earlier job signed a transaction from that wallet, and the console cannot yet prove that it will never land. Sending anything else from the wallet first could pay twice, or collide with its nonce, so nothing was started.

Work through these in order.

1. **Resume that job, by its id.** Open **Recent jobs** (on both tabs), find the id from the message and press **Resume**. Resume checks whether the transaction landed, and records it if it did. Otherwise it sends the same signed bytes again. It never signs a second transaction for the same step, except for a trade that can only revert (step 2), which is re-quoted and signed fresh. A step marked `dropped` is skipped. Without the console, use `curl -X POST -H "x-api-key: $API_KEY" http://127.0.0.1:3100/api/<path>/<id>/resume`, where `<path>` is `transfer/fund`, `transfer/sweep`, `sell` or `launch`.
2. **For a trade (a buy or a sell), wait for its deadline.** A buy carries a deadline 300 s after the block it was priced at, and a sell 20 s. The 409 for a trade gives the deadline as a block time. A trade counts as dead only when all of these hold, on two checks at least 15 s apart:
   - the latest block is past its deadline;
   - the wallet's nonce count at that same block shows the trade's nonce still unused;
   - there is no receipt and no transaction by hash.

   The bytes can then only revert. What happens next depends on which button you press:
   - **Resume on the trade's own job** marks the step `expired`, re-quotes it and signs one fresh trade.
   - **Starting a new job from the wallet**, such as a replacement sell, marks the old step `dropped` on the second start. `dropped` is final for the old job. Its Resume skips that step and never trades it again, so the new job's trade is the only one.

   If the wallet's nonce was already used by that block but no receipt is visible yet, the trade may have landed and a read node is lagging. It is never re-quoted. Resume it again later: it records the trade once its receipt shows.
3. **"Checking an earlier send of job `<id>` … try again in 15 s."** The console has seen once that the transaction is dead: another transaction used its nonce, or a trade's deadline passed with its nonce still unused. Read nodes can lag, so it needs a second look at least 15 s later. Press the same button again after 15 s. The second check marks the old step `dropped`.
4. **Last resort, for a transfer or an approval stuck for good.** Use this when Resume keeps failing and the wallet's nonce never moves. Never do it for a trade; wait for the trade's deadline instead.
   1. Export the wallet's key (Launch tab: **Export dev wallet**, **Export bundle** or **Export N selected** for a dev or bundle wallet; Transfer tab: **Export source wallet**, **Export destination** or **Export N selected** for a source or destination wallet).
   2. In a wallet app on Elysium through the Montra RPC (`https://rpc.montramarkets.xyz`, chain 99901), send **0 HYPE to the wallet's own address** at the stuck nonce. The stuck nonce is the step's `nonce` in the job record (`GET /api/jobs`), and is normally the wallet's next nonce. If Montra answers `nonce-pending`, the old bytes are still on their way: stop and wait for them.
   3. Once the self-transfer lands, the account's nonce is past the stuck one. Start the new job, wait 15 s, and start it again. The second check marks the old step `dropped`, and the new job goes ahead.

### A job won't resume because a wallet it names was deleted

A fund or sweep job is only resumed while every wallet it names is still in the keystore, so Resume refuses (409) one whose wallet was deleted:

> this job names a wallet (`<walletId>`) that is no longer in your keystore, so it cannot be resumed. Restore it with `npm run archive:restore -- <walletId>` (it comes back with the same id), then Resume.

If that job still has a send that may land, every new fund and sweep from the same wallets, and the launch preflight, keep saying "Resume that job first", and the job itself cannot resume. The way out:

1. On the server, run `npm run archive:restore -- <walletId>` (add `--user <name>` on a multi-user deployment; the 409 includes it). A deleted wallet is archived, not destroyed, and a restore keeps its id.
2. Press **Resume** on that job in **Recent jobs**. It now finds the wallet and settles the pending send.

### Limits to know

- On a row with an anti-snipe window, the buys wait until the window ends. There is no option to buy inside it, where a buy keeps about 1% of its tokens.
- `MAX_WALLETS` caps the wallets per role per user (default 25): bundle wallets and destination wallets are counted separately.
- A logo is at most 2 MB (PNG, JPEG, WebP or GIF, at least 64x64). Montra clears an upload that no launch names after about an hour, so the logo is uploaded at preflight.

## Relay route on the Launch tab

Step 3 (Fund) and step 7 (Sweep) each have a **Route**: **Direct**, the default, or **Through Relay**.

- **Direct** is a plain transfer: the dev wallet pays each bundle wallet, and each bundle wallet pays the dev wallet back. The chain shows both.
- **Fund through Relay** works as the Transfer tab's send does (below), with the dev wallet as the source: one Relay deposit per bundle wallet, Exact or Top up, the same checks, pacing and double-pay guard. It needs the **HYPE** quote. With an ERC-20 quote the option is off, because the quote token would have to follow directly and show the link anyway.
- **Sweep through Relay** has each bundle wallet pay its HYPE to a Relay deposit address; a Relay solver pays the dev wallet.
  - The wallet sends its balance less a small gas reserve, and Relay keeps its fee out of what arrives (about 0.000465 HYPE a wallet on 2026-11-29).
  - **Dust is left.** A wallet with less than `RELAY_SWEEP_MIN_HYPE` (default 0.002) to send, or whose Relay fee would be above the fee limit, is skipped and named in the job. The job does not fail for it.
  - **Tokens still go directly.** Relay carries HYPE only, so a token or quote ticked for the sweep is a direct transfer to the dev wallet, visible on chain. Choosing Relay unticks them; sell before sweeping.
  - If Relay refunds a deposit, the refund goes back to the wallet that paid. The job carries on with the other wallets and ends failed, naming the refunded ones; start a new sweep for them.
  - Each deposit is checked before it is signed: a plain transfer of exactly the wallet's amount to Relay's deposit address, with the dev wallet as the recipient.
- **What it keeps off the chain, and what it does not.** On chain, the bundle wallets are paid by a Relay solver and the dev wallet is paid by one. Relay's public API and explorer list the sender and the recipient of every request, so anyone who looks there sees the link.
- A resumed job keeps the route it was started with.

## Transfer tab

The Transfer tab moves HYPE between wallets of its own: a source wallet and destination wallets, kept apart from the Launch tab's dev and bundle wallets. Nothing on one tab touches the other's wallets.

- **Send** pays the destinations one to many **through Relay** (relay.link). For each destination, the source pays a Relay deposit address, and a Relay solver then pays the destination. HYPE only. Relay's fee and the gas come out of the source on top of the amounts. On 2026-11-29 the fee was about 0.000465 HYPE per wallet, whatever the amount.
  - **Exact** has Relay deliver the amount shown, whatever the wallet already holds.
  - **Top up to** reads each destination's balance just before its turn. Relay delivers only what the wallet is missing. A wallet that already holds the amount is skipped: no quote, no deposit, no fee.
- **No wallet is paid twice by a second send.** A new send, or a Resume, is refused (409) for any wallet an earlier send's Relay deposit landed for, as long as Relay has not reported that wallet paid. The message names the earlier job; Resume it. The console asks Relay before refusing, so once Relay has paid, refunded or given up, the wallet is free again, even if the earlier job is never resumed.
- **A wallet counts as paid only once Relay reports the fill.** The job waits for it (up to `RELAY_STATUS_TIMEOUT_MS`, default 2 minutes) before it quotes the next wallet.
  - If Relay refunds a deposit, the refund goes back to the source and the job stops. Resume skips the refunded wallet and pays the rest; start a new send for it.
  - If Relay is still working when the wait ends, the job fails. Resume checks again. It never pays a wallet twice.
- **The deposit is checked before it is signed.** It must be a plain transfer from the source to Relay's deposit address, quoted for the right recipient and amount. Its fee may be no more than the larger of `RELAY_MAX_FEE_BPS` (default 1%) of the amount and `RELAY_MAX_FEE_HYPE` (default 0.002 HYPE).
- **Pacing for Relay's rate limit.** Each wallet costs one Relay quote.
  - Wallets are always spaced evenly: `RELAY_WALLETS_PER_MIN` (default 4) a minute, so one every 15 seconds, never several at once. 5 wallets take a minute; 20 take about 5.
  - The wait counts from the previous wallet's quote, so the time Relay took to pay it is part of the 15 seconds. `RELAY_QUOTE_GAP_MS` (default 4 s) is a floor, if you set more wallets a minute.
  - This applies to every Relay send: this tab's, and the Launch tab's Relay fund and sweep.
  - A resumed job keeps the rhythm of the quotes it made before.
  - If Relay still answers 429, the job retries after 10, 20 and 30 s, then fails; Resume carries on.
  - Relay documents 50 quotes a minute with an API key. It publishes no limit for keyless use.
- **What it keeps off the chain, and what it does not.** On chain, each destination is paid by a Relay solver, not by the source. Relay's public API and explorer list the source and the recipient of every request, so anyone who looks there sees the link.
- **A dry run asks Relay for real quotes.** It sends the source and destination addresses to Relay, signs the deposits, and broadcasts nothing.
- **Relay's quote v2 API is deprecated** and retires on 2027-02-23. Before then, set `RELAY_API_KEY` (from Relay); with a key, the console uses quote v3.
- **Sweep back to source** collects what is left from the destinations into the source. It is a direct transfer from each destination to the source, visible on chain.
- The source wallet is its own Montra account, so it has its own daily budget of 600 non-trade sends, apart from the dev wallet's. The per-connection limits are shared by both tabs, because the server sends for both from one connection: 20 sends a minute and 6,000 a day, of which 2,000 may be non-trade. A large send here uses the same allowance a launch on the Launch tab needs.

Recent jobs marks each fund and sweep job as Launch or Transfer.

## Season tab

The Season tab ages wallets before they are used. **Funding wallets** pay HYPE through Relay into fresh **seed wallets**, one transfer each, spread over days with random amounts, gaps and daily counts. The seeds then sit. Once a seed has been funded for `SEASONED_MIN_HOURS` (default 24), the Launch tab can claim it as a bundle wallet and the Transfer tab as a destination wallet. The tab never buys, sells or holds a token.

- **Its wallets are its own.** Funding and seed wallets appear on no other tab, and no Launch or Transfer route can name one. They are not counted against `MAX_WALLETS`. Seed wallets are generated, never imported.
- **A campaign** is one funding wallet paying a list of seed wallets on a schedule fixed when it starts. The plan is previewed first, and the plan that starts is the one previewed.
  - Defaults: 3 days, 10 to 30 wallets a day, 0.05 to 0.15 HYPE each, 20 minutes to 4 hours apart.
  - Several campaigns run side by side, one per funding wallet. **Start on N funders** starts one per wallet, each with its own schedule.
  - **Keys first.** A campaign funds no wallet whose key has not been exported from this tab. A seed nobody can sign for is money gone.
  - The funding wallet must hold the deposits, Relay's fee per wallet and the gas. The preview shows the sum.
- **A seed counts as funded only when Relay reports the fill.** Until then it is *deposited*. If Relay refunds, the money is back in the funding wallet and the seed is planned again.
- **Failures.** A transfer that fails three times is abandoned and the campaign carries on. Three failures in a row halt the campaign; Resume carries on from the record. A Relay rate limit is not a failure: the transfer waits and is tried again.
- **Restarts.** Campaigns resume on their own when the server starts. Transfers that came due while it was down get new times; they are never sent in a burst.
- **Pause, resume, cancel.** Cancel is final. A paused, halted or cancelled campaign still follows a deposit already made until Relay fills or refunds it.
- **Every Relay quote of the tab is spaced** as on the other tabs: `RELAY_WALLETS_PER_MIN` (default 4) a minute, across all campaigns together.
- **A dry run funds nothing.** With `DRY_RUN=true` a campaign's transfers end *simulated*: no seed becomes claimable, and the campaign is never continued live. It still asks Relay for real quotes, which sends the wallet addresses to Relay.
- **Claiming.** *Claim seasoned* on the Launch and Transfer tabs takes the longest-funded seeds first, up to that tab's `MAX_WALLETS`. A claimed wallet keeps its HYPE and does not come back. *Withdraw* sets a seed aside so no claim takes it; *Restore* undoes that.
- **Super-mains and splits.** A funding wallet marked super-main pays the other funding wallets (a *split*, through Relay, minutes apart) and receives the funder sweep.
- **Sweep funders** sends what is left in the funding wallets to one super-main, through Relay or directly. A funding wallet with a campaign that is running, paused or halted is left alone.
  - **Seed wallets are never swept.** The sweep signs for funding wallets only; a request or a saved job that names anything else is refused whole.
- **What Relay keeps off the chain, and what it does not.** On chain a seed is paid by a Relay solver, not by its funding wallet. Relay's public API lists the sender and recipient of every request.
- A halted campaign is shown on the tab and in the activity log. Nothing alerts you.

## Security

- **Keystore:** AES-256-GCM under a key derived from `KEYSTORE_PASSPHRASE` with scrypt, one file per user, mode `0600`. It fails closed on a wrong passphrase.
- **Archive:** a deleted wallet is not destroyed. It moves to an archive (`ARCHIVE_MAX`, default 100), so a mis-click can be undone. The archive is not forever: once it holds more than `ARCHIVE_MAX` wallets the oldest are evicted, and `archive:purge` destroys a key for good.
- **Key backups are per tab.** **Download backup** on the Launch tab holds the dev wallet and the bundle wallets; on the Transfer tab it holds the source wallet and the destination wallets. A complete set of keys is therefore **two files**, one from each tab. Each file and its dialog say which wallets they hold and which they do not.
- **API key:** every route that changes anything needs `API_KEY` (header `x-api-key`). With no authentication configured, it fails closed.
- **Network:** the app binds `127.0.0.1`. Keep it that way, and let nginx (TLS and basic auth, `deploy/nginx.conf`) be the only way in.
- **Git:** `data/` (keystores, archive, history) and `.env` are gitignored. Back up `data/` and the passphrase separately.

## Multiple users

Each user has their own API key and keystore. Run `npm run user:add -- <name>`; the key is printed once. `--adopt` hands that user the existing single-user wallets. `npm run user:list` lists users and `npm run user:remove -- <name>` revokes one (their keystore stays on disk). `ADMIN_USERS` (comma-separated names) marks the admins.

## Recovering a deleted wallet

```bash
npm run archive:list                      # what was deleted, newest first (add -- --user <name>)
npm run archive:restore -- <id>           # put one back
npm run archive:purge -- <id> --confirm   # destroy its key, for good
```

`KEYSTORE_PASSPHRASE` must be set in `backend/.env`.

## Deploy on Ubuntu

```bash
sudo apt install nginx apache2-utils
npm install && npm run build           # builds frontend/dist, which the backend serves
cp backend/.env.example backend/.env   # then edit it, as in "Going live"
npm install -g pm2
pm2 start ecosystem.config.js          # one fork process; logs in logs/
pm2 save && pm2 startup

sudo htpasswd -c /etc/nginx/.htpasswd-launcher <you>
sudo cp deploy/nginx.conf /etc/nginx/sites-available/montra-launcher
# replace YOUR_HOSTNAME with your host, then:
sudo ln -s /etc/nginx/sites-available/montra-launcher /etc/nginx/sites-enabled/
sudo certbot --nginx -d YOUR_HOSTNAME
sudo nginx -t && sudo systemctl reload nginx
```

Run exactly one instance. `ecosystem.config.js` uses `exec_mode: 'fork'` with `instances: 1` on purpose: two processes would hand out the same nonces, and the send pacing is per process.

## What is deliberately not here

- The Launch tab funds its bundle wallets directly from the dev wallet. Only the Transfer tab's send goes through Relay.
- No disperser or custom contracts: Montra's RPC would not carry them.
- **No take-profit page yet.** Selling is manual, from step 6 (Sell) on the Launch tab.
- **No fee claiming yet.** Creator fees are not claimed by this console.
- No dApp or token pages.

