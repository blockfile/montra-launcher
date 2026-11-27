# montra-launcher

A console that launches a token on **Montra** (montramarkets.xyz) on **Elysium** (chain 99901, gas in HYPE), with the creator's first buy inside the launch transaction. It then buys, sells, funds and sweeps from your own wallets.

Design: `docs/superpowers/specs/2026-11-27-montra-launcher-console-design.md`.

**`DRY_RUN=true` is the default.** Nothing is broadcast until you set `DRY_RUN=false`.

## What it is

A Node backend and a React console, with two pages:

- **Transfer** holds the wallets. It generates them, funds them from the dev wallet, sweeps them back, sells their tokens and exports or deletes them.
- **Launch** is where you launch. You pick the token details, the quote asset, the fee tier and the anti-snipe window. Preflight simulates everything and shows the plan. You then arm it and press LAUNCH + BUY. A live result panel follows the launch, the buys that come after it and the sells. History sits below it.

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
3. Transfer, then Fund. This spreads HYPE (and the quote asset, if it is not HYPE) to the buy wallets.
4. Launch, then Preflight, then arm, then LAUNCH + BUY.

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

### Limits to know

- On a row with an anti-snipe window, the buys wait until the window ends. There is no option to buy inside it, where a buy keeps about 1% of its tokens.
- `MAX_WALLETS` caps the wallets per user (default 25).
- A logo is at most 2 MB (PNG, JPEG, WebP or GIF, at least 64x64). Montra clears an upload that no launch names after about an hour, so the logo is uploaded at preflight.

## Security

- **Keystore:** AES-256-GCM under a key derived from `KEYSTORE_PASSPHRASE` with scrypt, one file per user, mode `0600`. It fails closed on a wrong passphrase.
- **Archive:** a deleted wallet is not destroyed. It moves to an archive (`ARCHIVE_MAX`, default 100), so a mis-click can be undone.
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

- No Relay funding or wallet "seasoning".
- No disperser or custom contracts: Montra's RPC would not carry them.
- **No take-profit page yet.** Selling is manual, from the Transfer page.
- **No fee claiming yet.** Creator fees are not claimed by this console.
- No dApp or token pages.
