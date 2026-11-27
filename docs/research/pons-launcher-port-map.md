# pons-launcher → montra-launcher: port map

Mapped 2026-11-27, read-only, from `D:\projects\pons-launcher` at commit `661bf99` (clean working tree). Nothing in pons-launcher was modified and nothing was sent to any chain. The offline unit tests for the in-scope modules were run on a copy in a scratch directory, with the RPC pointed at a dead local port.

- "docs N" means line N of `docs/montra/llms-full.txt` (snapshot of 2026-11-27). "pl `file:N`" means a line in pons-launcher.
- Scratch output and the scripts that produced the tables are in `research/launcher/evidence/portmap/`: `depgraph.json` (every import edge), `inscope.json` (the classification), `strings.json` (the rebrand inventory with examples), `tests.json`, `test-counts-*.txt`, `test-run-backend.txt`, `env-usage.txt`.

Classes: **A** copy as is; **B** config, constant or naming changes only, including deleting out-of-scope branches and hook-ins; **C** logic to rewrite against Montra. C covers Montra's contracts (factory, router, pricing, launch flow) and also code that encodes Robinhood's RPC behaviour and must be rewritten for the Montra RPC's send rules (provider retries, fee policy, burst timing); **D** drop.

## 1. Summary

**In scope: 93 files, 26,001 lines** (not counting tests). Backend is 46 files and 9,409 lines; frontend is 41 files and 15,295 lines, 4,385 of them the two stylesheets; `shared/`, `deploy/`, `contracts/Disperse.sol` and the root files are 6 files and 1,297 lines. The in-scope set is the core console plus the modules it imports that have to go (the D rows), so their removal is visible.

| Class | Files | Lines | Share of lines |
| --- | ---: | ---: | ---: |
| A (copy as is) | 23 | 7,012 (4,385 are CSS) | 27% |
| B (config, names, trimming) | 35 | 8,446 | 32% |
| C (rewrite against Montra) | 16 | 7,400 | 28% |
| D (drop) | 19 | 3,143 | 12% |

**Tests:** 53 test files with 568 cases exercise the in-scope modules; all 568 pass offline (345 backend and `shared/`, 223 frontend). Of these, 113 cases test D modules and 30 test v2, disperser or Relay behaviour inside kept modules. That leaves 425 that port: 82 for A modules, 224 for B, and 119 for C modules, which will need rewriting along with their modules. No React component has a test; only the pure `.js` helpers do.

**Four facts that decide the port:**

1. **The live launch path is not v1.** pons v1 has been disabled since 2026-08-12 (`launchEnabled=false`, pl `frontend/src/components/LaunchForm.jsx:95-101`, `App.jsx:1007-1024`). The Launcher tab uses the v1 *wallets* (dev and bundle) but posts to `/v2/preflight` and `/v2/launch`, the pons v2 bonding-curve protocol (`prepareV2.js`/`fireV2.js`). `routes/launch.js` → `prepare.js` → `fire.js` is complete and tested, but hidden in the UI. Section 2 untangles the three things the code calls "v2".
2. **On Montra a bundle can't be pre-signed and burst behind the launch.** The Montra RPC runs every send before posting it and refuses one that reverts (docs 2162, 2218). A buy into a pool that does not exist yet would revert, so it would be refused (an inference from those lines). A send then waits in Elysium's public inbox, usually under 30 s and sometimes minutes, where anyone watching HyperEVM can read it (docs 2179-2181). Each account may have 4 sends on the way and 10 a minute (docs 2194, 2229), and one connection may send 20 a minute (docs 2195). So the order is forced: launch with the first buy, wait for it to land, then send paced bundle buys against the real pool. That is the shape of pons-launcher's v5 (letscash) tab, not of v1.
3. **Montra has no per-wallet cap and no restriction window.** Pools trade from their first block with no whitelist and no limit per wallet (docs 245, 900). The creator's first buy lands inside the launch, before anyone can trade, and never pays the anti-snipe fee (docs 167-170, 303-311). Everything v1 builds around the 2-block, 5%-cap window drops: `capCheck`, `restrictionBlocks`, `blockwait.js`, the 31-wallet cap, and the "one block late is the entire failure mode" fee bumps.
4. **Sending is the constraint.** A disperser can't be sent through the Montra RPC (docs 2173), so funding is direct transfers only. Plain HYPE transfers share a 40-a-minute "low-value" lane across all users (docs 2214) on top of the per-account limits. The existing paced loop (`pacedFunding.js`, one wallet every 8-9 s) already fits 10 a minute, but it posts through the disperser and has to be switched to direct transfers.

**The biggest rewrite items:**

1. **Launch builder** (`evm/factory.js`, `evm/abi.js`, `bundle/prepare.js`). Montra's `launch(LaunchParams)` has 12 fields (docs 841-865, 1376-1395): metadata URI and profile, `configId` row, supply, salt, fee route, `firstBuyAmount`/`firstBuyMinOut`, permit. The row menu is `configCount`/`getConfig`/`getModuleSet` (docs 825-837), and the token address comes from `predictTokenAddress(sender, salt, configId)` (docs 1400). The cross-check of a prediction against a static call of the real launch already exists in pons v2 (`evm/v2/factory.js`) and should be kept.
2. **Fire sequence** (`bundle/fire.js`; drop `blockwait.js`, `secondtick.js`, `sendrace.js`, the socket warm-up). Send the launch, wait for it to land (`montra_sendStatus`, docs 2257), read `TokenLaunched` for the token and `poolId` (docs 867-878), then quote, sign and send each bundle buy within the per-account and per-connection limits. `v5/launchBundle.js` and `v5/buy.js` are the closest template.
3. **Send layer** (`evm/provider.js`, `evm/fees.js`, `evm/receipt.js`, `evm/errors.js`). Montra answers `-32005` for `limit`, `budget`, `paused`, `busy`, `nodes`, `not-posted`, `barred` and `in-flight`, with `retryAfter` in seconds (docs 2202, 2216-2240); the provider retries those after 40-300 ms. `not-posted` means a send "may yet land: check before sending another". Fees need tip 0 and a cap of 2× the base fee (docs 2271): today's `getFees` falls back to legacy pricing on Elysium (section 12). Receipt polling every 50 ms would spend about 600 reads per send against a budget of 6,000 a minute (docs 2190).
4. **Trade builders** (`evm/router.js`, `evm/pricing.js`). `LaunchRouter.swapExactIn` and `quoteExactIn`, with the PoolKey from `LaunchLens.tokenView` or the hook (docs 545-619), and the anti-snipe buy rate (`buyEffectiveTotalFee`, docs 1041-1059). This replaces SwapRouter/SwapRouter02, WETH and the unwrap multicall.
5. **Sell path** (`bundle/prepareSell.js`, `bundle/fireSell.js`, and a Montra provenance reader to replace `evm/v2/holdings.js` behind `/sellable`). Approve the token to LaunchRouter, then swap, one after the other per wallet (docs 2182). Approvals are capped at 5 a minute per account (docs 2212). The "no slippage floor" decision meets a public inbox wait: "the minimum you sign for is what protects you" (docs 2181).
6. **Funding** (`wallets/funding.js`, `FundPanel.jsx`, `pacedFunding.js`). Direct HYPE transfers only, paced to at most 4 in flight and 10 a minute from the dev account, backing off on `retryAfter`. Keep `fundShortfall.js` so a stopped run resumes without paying anyone twice. The sweep has the same limits, though from many accounts.
7. **Pricing model** (`shared/bundleShare.js` and the share columns of `WalletsPanel.jsx`). Montra's seed is one concentrated position from `startTick` (`LaunchLens.seedPreview`, docs 1402), with the hook's fee taken from a buy's input (docs 921-928). This replaces the pons v1 opening-tick estimate and the 5% cap check.
8. **Logo and metadata** (`ipfs/upload.js`, `LogoField.jsx`). Montra's `POST /api/metadata/image` (raw bytes, 2 MB, 20 an hour) and `POST /api/metadata` (docs 792-823). A launch should set both `metadataURI` and `profile.logo` (docs 794).
9. **Launch form and step plan** (`LaunchForm.jsx`, `App.jsx`, `quoteAsset.js`). Row choice (quote, fee tier, anti-snipe window), supply, fee route (own wallet, another address, a 2-4 way split, or `HOLDERS = address(1)`, docs 1456), first buy and its minimum. The protocol selector and the 31/32 exemption limit go.

## 2. Read this first: which "v1" and which "v2"

The code uses "v2" for three different things, and the console's live launch path crosses two of them:

| Name in the code | What it is | Files | Status |
| --- | --- | --- | --- |
| **pons v1 protocol** | `PonsLaunchFactory` 0xA5aA…51feB: Uniswap v3 pool, atomic dev buy, 2-block capped window | `evm/factory.js`, `evm/router.js`, `bundle/prepare.js`, `bundle/fire.js`, `blockwait.js`, routes `/preflight` `/launch` | Disabled on chain since 2026-08-12; hidden by `SHOW_PONS_V1 = false` (pl `LaunchForm.jsx:100`) |
| **"V2 bundler"** (distributor strategy) | No dev buy; one `BundleDistributor` contract buy split across 30 wallets after snipers exit, against the **pons v1** factory | `routes/distributor.js`, `evm/distributor.js`, `store/distributors.js`, `contracts/BundleDistributor.sol`, `BundlerV2Panel.jsx`; roles `distdev`/`distfunding`/`distbundle` | Hidden by `SHOW_V2_BUNDLER = false` (pl `App.jsx:123`), because v1 is disabled |
| **pons v2 protocol** | A different factory (0x7eD5…C7e): bonding curve, declared snipe-tax exemption list, salt-predicted curve, ERC-20 "paired" quote assets | `evm/v2/*`, `bundle/prepareV2.js`, `fireV2.js`, `secondtick.js`, `pairQuote.js`, `swapToPair.js`, `swapFromPair.js`, routes `/v2/*` | **Live.** The Launcher tab (variant `v1`) launches here |
| **"V2" tab** (variant `v2`) | The same pons v2 protocol, with its own wallets (`v2dev`/`v2bundle`), Relay-solver funding and "external funding" | `relay/*`, `QuotePanel.jsx`, `ExternalFundPanel.jsx`, `HolderFeesPanel.jsx`, `/v2/relay/*` | Live tab |

So the v1 launch flow mapped in section 5 is the pons v1 code: still mounted and tested, but no longer called by the console. The newest launch safeguards (the prediction cross-check against a static call, the fire-time re-check, the ERC-20 quote path) live in the pons v2 files. Section 10 says which of those generalize.

## 3. Backend modules (`backend/src`, `server.js`, config)

Short names: `x.js` is `backend/src/x.js`, `be/` is `backend/`, `fe/` is `frontend/src/`, `c/` is `frontend/src/components/`. Line ranges in the change notes are pons-launcher's. Test counts are measured.

| Path | Lines | What it does | Class: what changes | Imports (in repo; * = out of scope) | Imported by (non-test) | Tests (cases) |
| --- | ---: | --- | --- | --- | --- | --- |
| `backend/server.js` | 185 | Express entry point: JSON body limit, static console build, `/api/health`, `identify` auth, mounts every router, boot-time factory check, v4 campaign resume, v5 allowlist warm-up. | **B**: Drop every out-of-scope mount (lines 13-42, 57, 88, 92-99, 134-160); `factory.validate()` becomes a Montra registry/factory check; rename `pons-launcher`. | config.js, evm/errors.js, evm/factory.js, evm/v5/factory.js*, middleware/auth.js, routes/distributor.js*, routes/holderFees.js*, routes/launch.js, routes/tp.js*, routes/v3.js*, routes/v4.js*, routes/v5.js*, routes/v6.js*, routes/v7.js*, routes/v8.js*, routes/wallets.js, tp/hostGate.js*, users/users.js, v4/runner.js* | - | activity.admin.test.js (18) |
| `backend/package.json` | 42 | Backend workspace manifest: `node --test` script, user/archive CLIs, measurement scripts; deps dotenv, ethers ^6.13.5 (lock 6.17.0), express 4, solc, @noble/curves. | **B**: Rename; drop `solc` (only `evm/deploy.js`), `@noble/curves` (only the tp browser script) and the v2/v4/latency/burst/pairs/tick-race/inclusion/tp scripts. | - | - | - |
| `backend/.env.example` | 290 | Annotated template for `backend/.env` (290 lines). | **B**: See section 7: keep the core keys, rename the ETH/pons ones, drop relay/v2/v3/tp. | - | - | - |
| `backend/src/config.js` | 451 | Reads every env key into one object, with defaults; `assertLiveReady()` refuses `DRY_RUN=false` without a passphrase and API key. | **B**: Defaults change to Elysium (RPC, chain 99901, explorer, registry); 60 of its 83 keys belong to dropped tabs or dropped mechanisms (section 7). | users/users.js | be/scripts/archive.js, be/scripts/deploy-contract.js, be/scripts/inclusion.js, be/scripts/latency.js, be/scripts/tick-race.js, be/server.js, bundle/fire.js, bundle/fireSell.js, bundle/prepare.js, bundle/prepareSell.js, evm/blocknumber.js, evm/erc20.js, evm/factory.js, evm/provider.js, evm/receipt.js, evm/router.js, ipfs/upload.js, middleware/auth.js, routes/launch.js, routes/wallets.js, store/activity.js, store/dispersers.js, store/distributors.js, store/history.js, users/users.js, wallets/funding.js, wallets/keystore.js; +51 out of scope | activity.admin.test.js (18), wallets.quotePacing.test.js (4) |
| `backend/src/ethPrice.js` | 77 | Server-side ETH/USD price (Coinbase, then CoinGecko), cached 60 s with a 15 s negative cache. | **B**: Point it at HYPE/USD; Montra's own `GET /api/config` already carries `quotes[].usd` for HYPE (`docs/montra/api-config-2026-11-27.json`). | - | routes/launch.js; +4 out of scope | ethPrice.test.js (7) |
| `backend/src/evm/abi.js` | 87 | Human-readable ABIs for PonsLaunchFactory (TokenParams, LaunchConfig, DexConfig, LaunchedToken), SwapRouter / SwapRouter02 and the pons token getters. | **C**: Replace with Montra's ABIs from `docs/montra/abis.json` (LaunchFactory, LaunchRouter, LaunchLens, LaunchHook, LaunchToken, LaunchpadRegistry). | - | evm/factory.js, evm/router.js; +1 out of scope | - |
| `backend/src/evm/blocknumber.js` | 35 | Reads the EVM's own `block.number` through Multicall3 `getBlockNumber()`, because on Robinhood Chain it is L1-derived and ticks every ~16 s. | **D**: Only `fire.js` and two measurement scripts use it, to wait out pons's launch-block ban. Montra has no launch-block rule. | config.js, evm/provider.js | be/scripts/latency.js, be/scripts/tick-race.js, bundle/fire.js | - |
| `backend/src/evm/deploy.js` | 154 | Compiles `contracts/*.sol` with solc and deploys them (Disperse, BundleDistributor), with a cost estimate. | **D**: Deploying your own contract cannot be sent through the Montra RPC (docs 2173). | evm/fees.js, evm/provider.js, evm/receipt.js | be/scripts/deploy-contract.js, routes/wallets.js; +1 out of scope | - |
| `backend/src/evm/disperse.js` | 107 | Client for `contracts/Disperse.sol`: when to batch (5+ recipients), how to split a run across several dispersers, building `disperse()` calls. | **D**: A custom disperser is refused by the Montra RPC (docs 2173); funding is direct transfers only. | evm/provider.js, store/dispersers.js | routes/wallets.js, wallets/funding.js | disperse.test.js (8) |
| `backend/src/evm/errors.js` | 42 | `rpcMessage(err)`: digs the node's own message (and code) out of an ethers error, capped at 300 chars. | **A**: Worth extending to surface Montra's `data.montra` reason and `retryAfter` (docs 2216-2240). | - | be/scripts/deploy-contract.js, be/server.js, bundle/blockwait.js, bundle/fire.js, bundle/fireSell.js, bundle/prepare.js, wallets/funding.js; +16 out of scope | errors.test.js (4) |
| `backend/src/evm/erc20.js` | 188 | ERC-20 read/transfer surface plus Multicall3 batch reads of native and token balances for many owners. | **A**: Multicall3 is at the canonical address on Elysium (docs 1729). A batched read counts by weight against 6,000/min (docs 2190). | config.js, evm/provider.js | wallets/funding.js; +16 out of scope | - |
| `backend/src/evm/factory.js` | 220 | PonsLaunchFactory client: `toTokenParams`, launch/dex config reads, `describeToken` provenance, `predictTokenAddress(params, cfg, dex, salt, deployer)`, `buildLaunchTx`, boot `validate()`. | **C**: Rewrite: Montra `configCount/getConfig/getModuleSet/launchFee/launchEnabled`, `predictTokenAddress(sender, salt, configId)`, `launch(LaunchParams)` (docs 1376-1404). | config.js, evm/abi.js, evm/provider.js | be/server.js, bundle/prepare.js, bundle/prepareSell.js, routes/launch.js; +3 out of scope | prepare.test.js (5) |
| `backend/src/evm/fees.js` | 31 | `getFees(bumpPct)`: EIP-1559 pair from `getFeeData()` when both fields are truthy, else legacy `gasPrice`; `gasCost()`. | **C**: On Elysium `eth_maxPriorityFeePerGas` is 0, and `0n` is falsy, so this falls to legacy `gasPrice` (about 1 gwei, bumped 25%) against a 0.5 gwei base; when that call fails ethers 6.17.0 supplies a 1 gwei tip. Use type 2, tip 0, maxFee = 2 x base (docs 2271). | evm/provider.js | bundle/prepare.js, bundle/prepareSell.js, evm/deploy.js, routes/launch.js, wallets/funding.js; +35 out of scope | - |
| `backend/src/evm/pricing.js` | 92 | Re-exports the shared opening-tick estimate and cap check; reads a Uniswap v3 pool's `slot0` through the dex factory; quotes a v1 sell at spot. | **C**: Montra pools are v4 pools behind a hook: read `LaunchLens.tokenView`/`poolView`, quote with `LaunchRouter.quoteExactIn` as an `eth_call` (docs 545-575). | evm/provider.js, shared/bundleShare.js | bundle/prepare.js, bundle/prepareSell.js | pricing.test.js (10) |
| `backend/src/evm/provider.js` | 166 | Shared `JsonRpcProvider`: keep-alive https agent (96 sockets), a 20 s timeout, `batchMaxCount: 1`, retries for Robinhood's flaky `-32601` and for rate-limit refusals, `warmPool`, `poolStats`. | **C**: The retry rules are Robinhood's. Montra answers `-32005` for limit, budget, paused, busy, nodes, not-posted, barred and in-flight, with `retryAfter` in seconds (docs 2202, 2216-2240); a 40 ms re-send of a `not-posted` send is wrong. | config.js | be/scripts/burst.js, be/scripts/deploy-contract.js, be/scripts/inclusion.js, be/scripts/latency.js, be/scripts/tick-race.js, be/scripts/wallets.js, bundle/fire.js, bundle/fireSell.js, bundle/prepare.js, bundle/prepareSell.js, evm/blocknumber.js, evm/deploy.js, evm/disperse.js, evm/erc20.js, evm/factory.js, evm/fees.js, evm/pricing.js, evm/router.js, routes/wallets.js, wallets/funding.js; +55 out of scope | provider.test.js (7) |
| `backend/src/evm/receipt.js` | 51 | `waitForReceipt`: polls `getTransactionReceipt` every 50 ms for up to 120 s. | **B**: Sends take about 30 s through the inbox and sometimes minutes (docs 2179-2181): poll every 1-2 s, raise the timeout, and use `montra_sendStatus` (docs 2257). | config.js | bundle/fireSell.js, evm/deploy.js; +13 out of scope | receipt.test.js (3) |
| `backend/src/evm/router.js` | 172 | Builds the bundle buy (`exactInputSingle`, native in, `amountOutMinimum` 0) and the sell (`multicall[exactInputSingle, unwrapWETH9]`) for SwapRouter or SwapRouter02, picked by `routerRequiresDeadline`. | **C**: Rewrite against `LaunchRouter.swapExactIn(PoolKey, zeroForOne, amountIn, minAmountOut, recipient, deadline)` (docs 601-619). No WETH, no unwrap. | config.js, evm/abi.js, evm/provider.js | bundle/prepare.js, bundle/prepareSell.js | - |
| `backend/src/evm/rpcurl.js` | 37 | `maskRpcUrl`: strips the path, query and userinfo before an RPC URL is printed. | **A** | - | be/scripts/inclusion.js | rpcurl.test.js (4) |
| `backend/src/evm/sendrace.js` | 111 | Sends one signed transaction down several endpoints at once and keeps the first acceptance. Used only by `scripts/inclusion.js`. | **D**: There is one send path, the Montra RPC (or self-posting to the inbox). | - | be/scripts/inclusion.js | sendrace.test.js (6) |
| `backend/src/evm/timing.js` | 75 | Monotonic clock, rounding and min/median/p95 summaries for launch timing records. | **A** | - | be/scripts/burst.js, be/scripts/inclusion.js, be/scripts/latency.js, be/scripts/tick-race.js, bundle/blockwait.js, bundle/fire.js, bundle/secondtick.js | timing.test.js (7) |
| `backend/src/bundle/prepare.js` | 251 | v1 preflight: reads configs, predicts the token address from a random salt, estimates and signs the launch (`value` = launchFee + dev buy), then signs one router buy per bundle wallet with a fixed gas limit, checks the 5% cap, and computes the bundle's share. | **C**: Rewrite: Montra `LaunchParams`, `firstBuyAmount/firstBuyMinOut`, row choice; bundle buys cannot be sent until the launch has landed (section 5). | config.js, evm/errors.js, evm/factory.js, evm/fees.js, evm/pricing.js, evm/provider.js, evm/router.js, wallets/funding.js, wallets/keystore.js, wallets/variants.js, shared/bundleShare.js | routes/launch.js | prepare.isolation.test.js (2), prepare.test.js (5) |
| `backend/src/bundle/fire.js` | 295 | v1 fire: warms sockets, reads `block.number`, broadcasts the launch, waits for the block to tick (`blockwait`), bursts every pre-signed buy at once, collects receipts and a timing report (`sameBlock`, `tickToWireMs`). | **C**: Rewrite as launch, then wait for it to land, then paced buys within 4 in flight per account and 20 sends a minute per connection (docs 2194-2195, 2229). | bundle/blockwait.js, config.js, evm/blocknumber.js, evm/errors.js, evm/provider.js, evm/timing.js | routes/launch.js | fire.test.js (17) |
| `backend/src/bundle/blockwait.js` | 272 | Overlapping 25 ms polls of `block.number` until it passes the launch block (pons's `LaunchBlockBuyBlocked`), with a lateness estimate. | **D**: No launch-block rule on Montra, and 40 polls a second would eat the read budget (docs 2190). | evm/errors.js, evm/timing.js | bundle/fire.js | blockwait.test.js (17), fire.test.js (17) |
| `backend/src/bundle/secondtick.js` | 273 | Holds a pons v2 launch until a wall-clock second has just begun, because the v2 snipe tax steps on whole seconds. Used only by `fireV2.js`. | **D**: Montra's anti-snipe window counts from when the launch is posted to the inbox (docs 975), so second alignment buys nothing. | evm/timing.js | +1 out of scope | secondtick.test.js (13) |
| `backend/src/bundle/prepareSell.js` | 431 | Sell-all preflight: checks the token against the v1 or v2 factory record and the account's owned addresses, then signs approve (exact balance) and sell at nonces n and n+1 for every holding bundle wallet, with no slippage floor. | **C**: Rewrite: Montra provenance, approve the token to LaunchRouter, `swapExactIn` with `zeroForOne` reversed; reconsider the zero floor (section 5). | bundle/prepareV2.js*, config.js, evm/factory.js, evm/fees.js, evm/pricing.js, evm/provider.js, evm/router.js, evm/v2/curve.js*, evm/v2/holdings.js*, wallets/keystore.js, wallets/variants.js | routes/launch.js, routes/wallets.js; +1 out of scope | prepareSell.test.js (21) |
| `backend/src/bundle/fireSell.js` | 290 | Broadcasts every wallet's approve then sell at once (awaiting only the approve's broadcast), then reads receipts and works out each wallet's ETH received from balance deltas. | **C**: Approve and sell from one account must be sequential on Montra (docs 2182), and approvals are limited to 5 a minute per account (docs 2212). | config.js, evm/errors.js, evm/provider.js, evm/receipt.js | routes/wallets.js | fireSell.test.js (15) |
| `backend/src/ipfs/upload.js` | 88 | Pins a logo through ponsfamily's undocumented IPFS worker (multipart, spoofed `Origin: ponsfamily.com`, 5 MB), returning `ipfs://` and a gateway preview URL. | **C**: Rewrite against Montra's `POST /api/metadata/image` (raw bytes, 2 MB, 20 an hour) and `POST /api/metadata` (docs 792-823); a launch needs both `metadataURI` and `profile.logo`. | config.js | routes/launch.js | upload.test.js (8) |
| `backend/src/middleware/auth.js` | 60 | `identify` resolves the caller (single-tenant default or per-user key), `requireApiKey`, and `requireAuthConfigured` for key-exporting routes. | **A** | config.js, users/users.js | be/server.js, routes/launch.js, routes/wallets.js; +8 out of scope | auth.test.js (6), wallets.backup.test.js (14) |
| `backend/src/routes/launch.js` | 260 | `/eth-price`, `/gas`, `/configs`, `/logo`, `/preflight`, `/launch` (with the per-account launch lock), the pons v2 `/v2/*` routes and `/launches`; exports `jsonSafe` and `withLaunchLock`. | **B**: Keep the lock, `jsonSafe` and the route shapes; drop `/v2/*` (lines 180-242); `/gas` must use Montra's buy and sell gas (docs 913). | bundle/fire.js, bundle/fireV2.js*, bundle/prepare.js, bundle/prepareSell.js, bundle/prepareV2.js*, config.js, ethPrice.js, evm/factory.js, evm/fees.js, evm/v2/factory.js*, ipfs/upload.js, middleware/auth.js, store/history.js, wallets/keystore.js, wallets/variants.js | be/server.js, routes/wallets.js | jsonSafe.test.js (2), launchLock.test.js (3) |
| `backend/src/routes/wallets.js` | 1027 | Wallet list, generate, import, role move, delete-to-archive, export, scoped backup, `/fund`, `/sweep`, `/sellable`, `/sell/preflight`, `/sell`, disperser CRUD, `/activity`, `/users`, plus pair-swap, Relay and seasoned-claim routes. | **B**: Keep the core routes; drop the pair, Relay, seasoned and disperser routes and imports (section 9); `/sellable` needs a Montra provenance reader in place of `evm/v2/holdings.js`. | bundle/fireSell.js, bundle/pairQuote.js*, bundle/prepareSell.js, bundle/swapFromPair.js*, bundle/swapToPair.js*, config.js, evm/deploy.js, evm/disperse.js, evm/provider.js, evm/v2/holdings.js*, middleware/auth.js, relay/funding.js*, relay/timedFunding.js*, routes/launch.js, store/activity.js, store/dispersers.js, store/distributors.js, store/history.js, users/users.js, v4/seasoned.js*, v4/store.js*, wallets/funding.js, wallets/keystore.js, wallets/variants.js | be/server.js | activity.admin.test.js (18), wallets.archive.test.js (4), wallets.backup.test.js (14), wallets.pairColumn.test.js (5), wallets.quotePacing.test.js (4), wallets.test.js (5) |
| `backend/src/store/activity.js` | 205 | Per-user JSON activity log (fund, sweep, sell, deploy, wallets, export), with the ADMIN_USERS read-only view and a `summariseTransfers` helper. | **A** | config.js, users/users.js | be/scripts/archive.js, routes/wallets.js; +24 out of scope | activity.admin.test.js (18), wallets.archive.test.js (4), activity.test.js (7) |
| `backend/src/store/history.js` | 86 | Per-user launch history (`launches[.<user>].json`), newest first. | **A** | config.js | routes/launch.js, routes/wallets.js, wallets/keystore.js | history.test.js (1), keystore.test.js (15) |
| `backend/src/store/dispersers.js` | 115 | Per-user list of deployed Disperse contracts, with `DISPERSER_ADDRESSES` as the fallback. | **D**: Dispersers are dropped. | config.js | be/scripts/deploy-contract.js, evm/disperse.js, routes/wallets.js | dispersers.test.js (9) |
| `backend/src/store/distributors.js` | 76 | Per-user record of the v2 BundleDistributor contract. Imported by `routes/wallets.js` only for `/sellable`'s owner set. | **D**: Part of the dropped v2 distributor. | config.js | routes/wallets.js; +2 out of scope | - |
| `backend/src/users/users.js` | 230 | Multi-user registry: slugged ids, hashed keys in `users.json`, a one-way multi-user latch, `isAdmin` from ADMIN_USERS. | **A** | config.js | be/scripts/archive.js, be/scripts/deploy-contract.js, be/scripts/user.js, be/scripts/wallets.js, be/server.js, config.js, middleware/auth.js, routes/wallets.js, store/activity.js | auth.test.js (6), activity.admin.test.js (18), users.test.js (14) |
| `backend/src/wallets/keystore.js` | 860 | The only module that touches plaintext keys: AES-256-GCM under a scrypt key from KEYSTORE_PASSPHRASE, atomic 0600 writes, per-user files, the encrypted delete archive (capped, evicts), roles and singleton roles. | **B**: Trim `ROLES` and `SINGLETON_ROLES` to the ported tabs (section 6); one comment names Robinhood Chain. | config.js, store/history.js | be/scripts/archive.js, be/scripts/deploy-contract.js, be/scripts/inclusion.js, be/scripts/user.js, be/scripts/wallets.js, bundle/prepare.js, bundle/prepareSell.js, routes/launch.js, routes/wallets.js, wallets/funding.js; +38 out of scope | prepare.isolation.test.js (2), wallets.archive.test.js (4), wallets.backup.test.js (14), wallets.test.js (5), archive.test.js (15), keystore.atomic.test.js (1), keystore.roles.test.js (4), keystore.test.js (15) |
| `backend/src/wallets/variants.js` | 94 | Maps a launcher variant to its role pair (`v1` dev/bundle, `v2`, `v5`) and whether it uses dispersers; unknown variants throw. | **B**: Keep only `v1` (or collapse it), with `dispersers: false`. | - | bundle/prepare.js, bundle/prepareSell.js, routes/launch.js, routes/wallets.js, wallets/funding.js; +5 out of scope | variants.test.js (9), variant.test.js (6) |
| `backend/src/wallets/funding.js` | 373 | Wallet balances (Multicall3, plus pair balances), `disperse()` (forced disperser, batched dispersers, or N concurrent direct transfers at hand-assigned nonces), `sweep()` (tokens first, then native) and `spendableFromBalance`. | **C**: Drop the disperser branches; the direct path sends all transfers concurrently from one account, which Montra caps at 4 in flight and 10 a minute (docs 2194, 2229), and plain HYPE transfers share a 40-a-minute lane across everyone (docs 2214). | config.js, evm/disperse.js, evm/erc20.js, evm/errors.js, evm/fees.js, evm/provider.js, wallets/keystore.js, wallets/variants.js | bundle/prepare.js, routes/wallets.js; +1 out of scope | wallets.pairColumn.test.js (5), funding.balances.test.js (9), funding.disperse.test.js (7), funding.test.js (5) |

## 4. Scripts, contract, frontend, shared and deploy

### 4.1 Backend scripts and contract

`scripts/v2-*`, `v4-simulate`, `rescue-distributor`, `pairs` and `tp-*` belong to out-of-scope tabs and are not listed. `scripts/lib/tp*` is the dApp's (section 11).

| Path | Lines | What it does | Class: what changes | Imports (in repo; * = out of scope) | Imported by (non-test) | Tests (cases) |
| --- | ---: | --- | --- | --- | --- | --- |
| `backend/scripts/user.js` | 51 | CLI: `user:add` (prints the key once, `--adopt`), `user:list`, `user:remove`. | **A** | users/users.js, wallets/keystore.js | - | - |
| `backend/scripts/archive.js` | 225 | CLI: list, restore and purge the encrypted archive of deleted wallets. Never prints key material. | **A** | config.js, store/activity.js, users/users.js, wallets/keystore.js | - | - |
| `backend/scripts/wallets.js` | 108 | CLI: lists keystore wallets with balances, per user and role, without printing the RPC URL. | **B**: Role names and ETH units. | evm/provider.js, users/users.js, wallets/keystore.js | - | - |
| `backend/scripts/latency.js` | 254 | Measures RPC round trip and block-tick detection lag from the box. | **D**: Built for pons's tick race. | config.js, evm/blocknumber.js, evm/provider.js, evm/timing.js | - | - |
| `backend/scripts/burst.js` | 183 | Measures what a bundle-sized burst of broadcasts costs. | **D**: A burst is what Montra's per-account and per-connection limits refuse. | evm/provider.js, evm/timing.js | - | - |
| `backend/scripts/inclusion.js` | 274 | Sends real 0-ETH self-transfers through several endpoints (with `--dual` racing) and reports sequencing latency. | **D**: Robinhood endpoints, and it signs real transactions. | config.js, evm/provider.js, evm/rpcurl.js, evm/sendrace.js, evm/timing.js, wallets/keystore.js | - | - |
| `backend/scripts/tick-race.js` | 252 | Experiments with landing a transaction in the first RPC block after the EVM tick. | **D**: pons v1 tick race. | config.js, evm/blocknumber.js, evm/provider.js, evm/timing.js | - | - |
| `backend/scripts/deploy-contract.js` | 163 | CLI wrapper of `evm/deploy.js` for Disperse and BundleDistributor. | **D**: Own contracts cannot be sent through the Montra RPC. | config.js, evm/deploy.js, evm/errors.js, evm/provider.js, store/dispersers.js, users/users.js, wallets/keystore.js | - | - |
| `contracts/Disperse.sol` | 75 | Ownerless native multi-send (`disperse`, `disperseEqual`), exact `msg.value`. | **D**: Refused by the Montra RPC (docs 2173). | - | - | - |

### 4.2 Frontend (console only; the dApp under `frontend/src/dapp` is section 11)

The console has no `ethers` import: every chain read and send goes through the backend. Only the dApp imports ethers.

| Path | Lines | What it does | Class: what changes | Imports (in repo; * = out of scope) | Imported by (non-test) | Tests (cases) |
| --- | ---: | --- | --- | --- | --- | --- |
| `frontend/package.json` | 34 | Console and dApp manifest: React 19, framer-motion, react-icons, ethers, fontsource, lightweight-charts and three (dApp only), Vite 8 with pinned rolldown and lightningcss binaries. | **B**: Rename; `lightweight-charts`, `three` and `space-grotesk` go with the dApp. | - | - | - |
| `frontend/index.html` | 16 | Console HTML shell with an inline SVG favicon. | **B**: Title. | - | - | - |
| `frontend/vite.config.js` | 77 | Vite config: a plugin that serves `shared/*.js` (CommonJS) to the dev server as ESM, the `/api` proxy, and `pageConfig()` reused by the dApp build. | **B**: Plugin name; the dApp entry is later phase. | - | - | - |
| `frontend/src/main.jsx` | 34 | React root: fonts, styles, restores the saved theme from `localStorage`. | **B**: Storage key `pons-launcher.theme`. | fe/App.jsx, fe/shell.css, fe/styles.css | - | - |
| `frontend/src/App.jsx` | 1383 | Console shell: sidebar tabs, top bar (chain, user, dry/live, API key), data loading, the step plan, the quote-asset state, and the v1/v2 panel stack; branches to V3-V8 consoles. | **B**: Strip tabs v2-v8 and the pair/quote state (section 9); step texts describe pons mechanics (5% cap, dev buy, ETH). | fe/ThemeToggle.jsx, fe/api.js, c/ActivityPanel.jsx, c/BundlerV2Panel.jsx*, c/DevWalletPanel.jsx, c/DispersersPanel.jsx, c/ExternalFundPanel.jsx*, c/FundPanel.jsx, c/Guide.jsx, c/HistoryPanel.jsx, c/HolderFeesPanel.jsx*, c/LaunchForm.jsx, c/Modal.jsx, c/PairSwapPanel.jsx*, c/QuotePanel.jsx*, c/ResultPanel.jsx, c/SellPanel.jsx, c/Sequence.jsx, c/Toaster.jsx, c/WalletsPanel.jsx, c/pairCurve.js, c/quoteAsset.js, fe/format.js, fe/pairAssets.js, fe/v3/V3Console.jsx*, fe/v4/V4Console.jsx*, fe/v5/V5Console.jsx*, fe/v6/V6Console.jsx*, fe/v7/V7Console.jsx*, fe/v8/V8Console.jsx*, fe/variant.js, shared/bundleShare.js | fe/main.jsx | - |
| `frontend/src/ThemeToggle.jsx` | 51 | Light/dark toggle, stored in `localStorage`. | **B**: Storage key. | - | fe/App.jsx | - |
| `frontend/src/api.js` | 178 | `api()` fetch wrapper with the API key (sessionStorage), `notify` toasts, `uploadLogo`, and backup download as JSON or XLSX. | **B**: Storage key `pons-launcher.apiKey`, event name `pons:notice`. | c/backupScope.js, c/xlsx.js | fe/App.jsx, c/ActivityPanel.jsx, c/Address.jsx, c/BackupControls.jsx, c/DevWalletPanel.jsx, c/DispersersPanel.jsx, c/FundPanel.jsx, c/LaunchForm.jsx, c/LogoField.jsx, c/SellPanel.jsx, c/WalletsPanel.jsx; +53 out of scope | - |
| `frontend/src/format.js` | 26 | `shortAddress` and other display-only formatting. | **A** | - | fe/App.jsx, c/Address.jsx; +1 out of scope | - |
| `frontend/src/variant.js` | 48 | The console's copy of the variant table (v1, v2) and `rolesFor`. | **B**: Keep v1 only; `dispersers: false`. | - | fe/App.jsx, c/DevWalletPanel.jsx, c/FundPanel.jsx, c/LaunchForm.jsx, c/WalletsPanel.jsx, c/backupScope.js; +2 out of scope | variant.test.js (6) |
| `frontend/src/shell.css` | 752 | Layout styles for the sidebar and top bar. | **A** | - | - | - |
| `frontend/src/styles.css` | 3633 | The console's stylesheet (3,633 lines). | **A**: A brand comment only. | - | - | - |
| `frontend/src/components/ActivityPanel.jsx` | 238 | Per-user activity log viewer, with the admin user selector. | **A** | fe/api.js, c/Address.jsx | fe/App.jsx | - |
| `frontend/src/components/Address.jsx` | 150 | Address display with a verified copy-to-clipboard and an optional explorer link. | **A** | fe/api.js, fe/format.js | c/ActivityPanel.jsx, c/DevWalletPanel.jsx, c/DispersersPanel.jsx, c/FundPanel.jsx, c/SellPanel.jsx, c/WalletsPanel.jsx; +36 out of scope | - |
| `frontend/src/components/BackupControls.jsx` | 153 | "Download backup" dialog for this tab's keys only (all, one tier, or ticked rows). | **B**: Variant list. | fe/api.js, c/Modal.jsx, c/Section.jsx, c/backupScope.js | c/DevWalletPanel.jsx, c/WalletsPanel.jsx | - |
| `frontend/src/components/DevWalletPanel.jsx` | 334 | Step 1: generate, import or delete the single dev wallet, with its balance. | **B**: Copy about the uncapped dev buy and ETH. | fe/api.js, c/Address.jsx, c/BackupControls.jsx, c/Modal.jsx, c/Section.jsx, c/Step.jsx, fe/variant.js | fe/App.jsx | - |
| `frontend/src/components/FundPanel.jsx` | 755 | Step 4: v1 paced funding through the disperser (8-9 s apart) and the sweep; for v2, Relay solver funding, the timed server-side job and the gateway-timeout guard. | **C**: Rewrite to paced direct HYPE transfers (one per POST, honouring `retryAfter`); drop all Relay and disperser UI. | fe/api.js, c/Address.jsx, c/Section.jsx, c/Step.jsx, c/pacedFunding.js, c/quoteAsset.js, c/quoteWindow.js, c/timedRate.js, fe/variant.js | fe/App.jsx | - |
| `frontend/src/components/Guide.jsx` | 131 | Collapsible first-time guide built from the live step plan. | **B**: Prose about ponsfamily.com, the EVM block and the cap. | - | fe/App.jsx | - |
| `frontend/src/components/HistoryPanel.jsx` | 34 | Recent launches with explorer links and the `sameBlock` count. | **B**: `sameBlock` has no Montra meaning. | c/Section.jsx | fe/App.jsx | - |
| `frontend/src/components/LaunchForm.jsx` | 733 | Step 5: token fields, protocol selector (v1 hidden), config, dev buy, logo, Preflight, arm and confirm, and the exemption-limit check; posts to `/v2/preflight` and `/v2/launch` today. | **C**: Rewrite for Montra's row menu (quote, fee tier, anti-snipe window), supply, fee route (wallet, address, split, holders), first buy and min-out, metadata. | fe/api.js, c/LogoField.jsx, c/Modal.jsx, c/Section.jsx, c/Share.jsx, c/Step.jsx, c/quoteAsset.js, fe/pairAssets.js, fe/variant.js | fe/App.jsx | - |
| `frontend/src/components/LogoField.jsx` | 123 | Logo picker with an acknowledgement, type and 5 MB checks, upload and preview. | **B**: Montra's limit is 2 MB (docs 794). | fe/api.js | c/LaunchForm.jsx; +2 out of scope | - |
| `frontend/src/components/Modal.jsx` | 208 | Accessible modal dialog and the `Fact` row used in confirmations. | **A** | - | fe/App.jsx, c/BackupControls.jsx, c/DevWalletPanel.jsx, c/LaunchForm.jsx, c/SellPanel.jsx, c/WalletsPanel.jsx; +43 out of scope | - |
| `frontend/src/components/ResultPanel.jsx` | 166 | Shows a plan or launch result at a glance: warnings first, cap breaches, `sameBlock`, raw JSON. | **B**: Fields change with the new plan shape. | c/Share.jsx, c/Step.jsx | fe/App.jsx; +6 out of scope | - |
| `frontend/src/components/Section.jsx` | 20 | Card wrapper and the `Busy` button. | **A** | - | c/BackupControls.jsx, c/DevWalletPanel.jsx, c/DispersersPanel.jsx, c/FundPanel.jsx, c/HistoryPanel.jsx, c/LaunchForm.jsx, c/SellPanel.jsx, c/WalletsPanel.jsx; +47 out of scope | - |
| `frontend/src/components/SellPanel.jsx` | 491 | Step 6: pick a sellable token, preflight the exit, confirm a floor-less sell from every bundle wallet. | **B**: Curve wording; the no-floor copy should change if a floor is added. | fe/api.js, c/Address.jsx, c/Modal.jsx, c/Section.jsx, c/Step.jsx | fe/App.jsx | - |
| `frontend/src/components/Sequence.jsx` | 54 | The step strip with the travelling "you are here" marker (framer-motion `layoutId`). | **A** | c/Step.jsx | fe/App.jsx; +7 out of scope | - |
| `frontend/src/components/Share.jsx` | 97 | Wording for share-of-supply figures (`pct`, `tokens`). | **A** | - | c/LaunchForm.jsx, c/ResultPanel.jsx, c/WalletsPanel.jsx | - |
| `frontend/src/components/Step.jsx` | 137 | Numbered step card with state (done, now, later) and its precondition line. | **A** | - | c/DevWalletPanel.jsx, c/DispersersPanel.jsx, c/FundPanel.jsx, c/LaunchForm.jsx, c/ResultPanel.jsx, c/SellPanel.jsx, c/Sequence.jsx, c/WalletsPanel.jsx; +39 out of scope | - |
| `frontend/src/components/Toaster.jsx` | 60 | Toasts raised by the `pons:notice` window event. | **A**: Event name only. | - | fe/App.jsx | - |
| `frontend/src/components/WalletsPanel.jsx` | 2645 | Step 3: the wallet table (2,645 lines): generate and import bundle wallets, per-row fund, buy mode and buy amount, auto-fill, share-of-supply and market-cap columns, gas reserve, the paired-launch pair column, the seasoned-wallet claim, bulk delete. | **C**: Remove the pair and seasoned parts and re-point the share math at Montra's seed; much of the ETH copy is UI text. | fe/api.js, c/Address.jsx, c/BackupControls.jsx, c/Modal.jsx, c/Section.jsx, c/Share.jsx, c/Step.jsx, c/autoFill.js, c/fundShortfall.js, c/pairBalance.js, c/pairCurve.js, fe/variant.js | fe/App.jsx | - |
| `frontend/src/components/autoFill.js` | 302 | Splits a typed total into per-wallet Buy amounts (`splitTotal`, randomised) and derives Fund from Buy; the pair variants convert between pair token and ETH. | **B**: Keep `splitTotal` and `fillAction`; drop the pair functions. | c/pairBalance.js | c/WalletsPanel.jsx | autoFill.test.js (35) |
| `frontend/src/components/backupScope.js` | 102 | What a v1/v2 key export covers, for the dialog text and file name. | **B**: Variant list. | fe/variant.js | fe/api.js, c/BackupControls.jsx | backupScope.test.js (14) |
| `frontend/src/components/fundShortfall.js` | 239 | `topUpPlan`: rewrites the Fund column to each wallet's remaining shortfall, rounding up, so a resumed funding run never pays a wallet twice. | **A**: Matters more on Montra, where a paced run is more likely to stop part-way. | c/pairBalance.js | c/WalletsPanel.jsx; +1 out of scope | fundShortfall.test.js (16) |
| `frontend/src/components/pacedFunding.js` | 88 | `runPacedFunding`: the browser-driven loop that posts `/fund` for one wallet at a time, 8-9 s apart, stoppable, never double-sending. | **B**: Post `viaDisperser: false`; the 8-9 s gap already fits 10 a minute per account, but it should also back off on `retryAfter`. | - | c/FundPanel.jsx | pacedFunding.test.js (11) |
| `frontend/src/components/pairBalance.js` | 157 | Scaled-integer decimal helpers (`toUnits`, `fromUnits`) and the pair column's status and shortfall. | **B**: Keep `toUnits`/`fromUnits` (used by autoFill and fundShortfall); drop the pair status. | - | c/WalletsPanel.jsx, c/autoFill.js, c/fundShortfall.js, c/quoteAsset.js; +1 out of scope | autoFill.test.js (35), pairBalance.test.js (16) |
| `frontend/src/components/quoteAsset.js` | 648 | The order of work as data: `stepOrder`, `stepNeed`, `fundGate`, `launchGate`, plus the paired-launch logic (holdings, shortfall, swap gate, quote-change impact). | **B**: Keep the step machinery; drop the pair and disperser branches. | c/pairBalance.js | fe/App.jsx, c/FundPanel.jsx, c/LaunchForm.jsx; +1 out of scope | quoteAsset.test.js (60) |
| `frontend/src/components/xlsx.js` | 199 | Dependency-free XLSX writer (inline-string cells), used for key backups. | **A** | - | fe/api.js; +2 out of scope | xlsx.test.js (5) |
| `frontend/src/components/timedRate.js` | 117 | The cadence and the four-a-tick cap of the server-held Relay timed funding job. | **D**: Relay (out of scope). | - | c/FundPanel.jsx, c/quoteWindow.js | timedRate.test.js (10) |
| `frontend/src/components/quoteWindow.js` | 257 | Projects whether the untimed v2 Relay funding run outlasts nginx's 180 s timeout. | **D**: Relay (out of scope). | c/timedRate.js | c/FundPanel.jsx | quoteWindow.test.js (25) |
| `frontend/src/components/pairCurve.js` | 153 | Which curve a paired pons v2 launch is priced on, and the pair-to-ETH conversion for display. | **D**: pons v2 paired launches; imported by App.jsx and WalletsPanel.jsx. | - | fe/App.jsx, c/WalletsPanel.jsx | pairCurve.test.js (18) |
| `frontend/src/components/DispersersPanel.jsx` | 205 | Step 2: deploy, list and remove Disperse contracts, with a cost quote. | **D**: Dispersers are dropped. | fe/api.js, c/Address.jsx, c/Section.jsx, c/Step.jsx | fe/App.jsx | - |
| `frontend/src/pairAssets.js` | 67 | The pons v2 approved quote-asset list (native first) and the selection helpers. | **D**: pons v2; Montra's own quote list is `QuoteRegistry` / `/api/config` `quotes`. | - | fe/App.jsx, c/LaunchForm.jsx; +1 out of scope | pairAssets.test.js (7) |

### 4.3 `shared/`, `deploy/`, root

| Path | Lines | What it does | Class: what changes | Imports (in repo; * = out of scope) | Imported by (non-test) | Tests (cases) |
| --- | ---: | --- | --- | --- | --- | --- |
| `shared/bundleShare.js` | 771 | Pure CommonJS arithmetic shared by the console and preflight: decimal parsing, pons v1 opening-tick estimate and 5% cap check, pons v2 constant-product curve walk, per-wallet best/worst range, paired-launch config. | **C**: Rewrite the pricing against Montra's seed: one concentrated range from `startTick` (`LaunchLens.seedPreview`, docs 1402) with the hook fee taken from the input; keep `parseAmount`, `formatUnitsStr`, `bpsOf` and the order-range idea. | - | bundle/prepare.js, evm/pricing.js, fe/App.jsx; +2 out of scope | bundleShare.erc20.test.js (6), bundleShare.pair.test.js (8), bundleShare.test.js (20) |
| `deploy/nginx.conf` | 57 | Generic TLS + basic-auth reverse proxy to 127.0.0.1:3100, 6 MB body cap (for pons's 5 MB logos), 180 s read timeout. | **B**: Rename; the body cap can drop to about 3 MB for Montra's 2 MB image limit. | - | - | - |
| `deploy/nginx-rhbond.conf` | 337 | The live rhbond.xyz site: console (lines 1-84), `api.` host (85-127), the public dApp host (128-299) and HTTP redirects (300-337); optional `x-api-key` per nginx user map. | **B**: Keep the console and api blocks with new hostnames; the dApp blocks are later phase. | - | - | - |
| `ecosystem.config.js` | 21 | pm2 app definition: one fork-mode process (never clustered, or two processes would reuse nonces). | **B**: Rename. | - | - | - |
| `package.json` | 36 | Root npm workspaces (backend, frontend) and proxy scripts. | **B**: Rename; drop the v2:watch, latency, burst, pairs and inclusion scripts. | - | - | - |

## 5. The v1 launch flow, end to end

### 5.1 The request path

`POST /api/preflight` and `POST /api/launch` (pl `routes/launch.js:157-178`). Both resolve the caller's keystore and the `variant` (default `v1`, which means the `dev` and `bundle` roles). Preflight returns `publicPlan(prepare(...))`, with every signed raw stripped (`:54-69`). Launch takes `withLaunchLock`, a per-account in-memory lock that answers 409 to a second launch, sweep or sell (`:23-48`). It then calls `prepare()`, `fire(plan)` and `historyFor(user).record({plan, result})`.

**`bundle/prepare.js`** (signs everything, sends nothing):

1. Requires a name, a symbol and a logo, because on pons the logo is part of the CREATE2 preimage (`:58-61`). Resolves the dev wallet and every bundle wallet id against the caller's own keystore before any RPC call (`:65-76`).
2. `factory.getConfigs()`: `launchFee`, the launch configs (pair token, initial tick, supply, `maxWalletBps`, `maxTxBps`, `restrictionBlocks`, `routerRequiresDeadline`) and the dex configs (router, pool fee). Both chosen configs must be enabled (`:78-85`).
3. `predictTokenAddress(params, launchConfigId, dexId, salt, dev)` with a random 32-byte salt (`:26-28`, `:89-95`). This is what lets buys be signed before the pool exists.
4. `getFees(25)`: fees raised 25%, because "being one block late is the entire failure mode" (`:23-24`, `:97`).
5. The launch: `value = launchFee + devBuyWei`, so the dev buy is the excess `msg.value` (`:102-104`). The gas estimate is raised 20%, and if the launch will not simulate nothing is signed (`:113-121`). It checks the dev wallet's balance, then signs at the dev wallet's `pending` nonce (`:123-143`).
6. Each bundle wallet: reads its balance. The amount is either fixed or "all", meaning balance minus `BUY_GAS_LIMIT` × max fee minus `GAS_BUFFER_ETH` (`:146-181`). `capCheck` against max-wallet and max-tx at the opening price only warns, because "a buy over the cap does not clamp, it REVERTS" (`:183-196`). `router.buildBuyTx` builds `exactInputSingle` with native value in, `amountOutMinimum` 0 and a 1-hour deadline (`:198-205`). The buy is signed at the wallet's `pending` nonce with the fixed gas limit (`:206-219`).
7. `bundleShare({protocol: 'v1'})`: the bundle's estimated share of supply, the same arithmetic the console shows (`:225`). The plan carries `restrictionBlocks`, `maxWalletBps`, `maxTxBps`, the router and the warnings (`:227-248`).

**`bundle/fire.js`** (only sends):

1. A dry run returns a simulated result (`:72-85`).
2. Opens `buys + 4` sockets ahead of time (`warmPool`, `:97-107`).
3. Reads the EVM's `block.number` through Multicall3 (`evm/blocknumber.js`), because the launch block is where every pool buy except the factory's own reverts with `LaunchBlockBuyBlocked` (`:6-23`, `:115-132`).
4. Broadcasts the launch (`:134-136`).
5. `waitForNextBlock`: overlapping polls every 25 ms, at most 4 in flight, up to 90 s, until `block.number` passes the launch block (`blockwait.js`; `:141-153`).
6. Bursts every pre-signed buy at once with `Promise.allSettled`, timing when each was issued and acknowledged (`:168-211`).
7. Waits for the launch receipt and each buy's (ethers' 4 s polling), and marks each buy confirmed or reverted (`:214-227`).
8. Returns the launch status, the buys, `waitedMs`, `sameBlock` (how many buys landed in the launch's block) and a `timing` breakdown (`tickToWireMs`, socket counts) (`:229-292`).

**The helper modules:**

| Module | Role in the flow | Used by | Montra |
| --- | --- | --- | --- |
| `bundle/blockwait.js` (272) | Holds the buys until `block.number` passes the launch block; estimates how late the tick was noticed | `fire.js` only | **D.** No launch-block rule, and 40 reads a second would spend the read budget (docs 2190) |
| `bundle/secondtick.js` (273) | Holds a **pons v2** launch until a wall-clock second has just begun, because the v2 snipe tax steps on whole seconds | `fireV2.js` only (not in the v1 path) | **D.** Montra's window counts from when the launch is posted to the inbox (docs 975), and the inbox wait dwarfs a second |
| `evm/sendrace.js` (111) | Sends one raw transaction down several endpoints and keeps the first acceptance | `scripts/inclusion.js` only; "nothing in the launch path uses it" (`:19-22`) | **D.** One send path; a duplicate on Montra answers `nonce-pending` (docs 2232) |
| `evm/timing.js` (75) | Monotonic clock and summaries for the launch's timing record | `fire.js`, `blockwait.js`, `secondtick.js`, 4 scripts | **A.** Still useful for measuring inbox latency |

### 5.2 pons and Robinhood assumptions, and what Montra has instead

| Assumption | Where in pons-launcher | pons / Robinhood fact | Montra fact (docs) | Port action |
| --- | --- | --- | --- | --- |
| **2-block restriction window and max-wallet caps** | `prepare.js:183-196`; `fire.js:6-23`; `blockwait.js:6-25`; `abi.js` LaunchConfig; `shared/bundleShare.js` `capCheck`; `routes/wallets.js:38-51`; README "Why the bundle wallets still matter" | Pool buys revert in the launch block; then max wallet 5% and cumulative 5.5% for `restrictionBlocks = 2` EVM blocks of about 16 s each | No whitelist, no per-wallet logic and no trading window (docs 245, 898-904). A row may carry an anti-snipe fee instead: up to 99% at launch, falling linearly to the pool's fee within at most 30 minutes, on buys only, never on the creator's first buy (docs 303-311, 943-1008) | Drop `capCheck`, the window fields, `blockwait.js` and the cap warnings. Show the anti-snipe terms (`earlyBuyFeeStartPips`, `earlyBuyFeeWindow` in the row) and the live buy rate instead |
| **EVM `block.number` is not the RPC height** | `evm/blocknumber.js`; `config.multicallAddress` | L1-derived, ticks every ~16 s while RPC blocks come every ~100 ms | Elysium is also an Arbitrum-style rollup (ArbSys withdrawals, docs 2170, 2298-2303), but no Montra rule depends on `block.number` | Drop `blocknumber.js`; keep Multicall3, which is at the canonical address on Elysium (docs 1729) |
| **`predictTokenAddress` with a salt** | `evm/factory.js:171-180`; `prepare.js:89-95` | The address depends on the full TokenParams (logo included), the configs, the salt and the deployer | `predictTokenAddress(address sender, bytes32 salt, uint256 configId)`; the token is a clone at `keccak256(abi.encode(msg.sender, salt))` (docs 1389, 1400). `launch` returns `(token, poolId)` (docs 1395) | Keep the random salt. Port the cross-check against an `eth_call` of the real `launch` from `evm/v2/factory.js` |
| **Atomic dev buy through `launchToken`'s `msg.value`** | `prepare.js:102-104`; README | Excess `msg.value` becomes the initial buy, exempt from the caps | Explicit `firstBuyAmount` (fee included) and `firstBuyMinOut`. On a HYPE row `value = launchFee + firstBuyAmount`; on an ERC-20 row `value = launchFee` and the first buy is pulled with an approval or a permit (docs 841, 864, 1399). Nothing trades before it (docs 170). `launchFee` was 0 on 2026-11-27 (`api-config`) | Rewrite; add `firstBuyMinOut`, previewed from `LaunchLens.seedPreview` (docs 841, 1402) |
| **The WETH pair** | `router.js:81-170` (sell unwraps WETH); `abi.js:50-63`; `pricing.js` v3 `slot0` | Pool is token/WETH on Uniswap v3; the router wraps on a buy and the sell needs `unwrapWETH9` | Native HYPE is `currency0 = 0x0…0` in a v4 PoolKey (docs 462-470); no wrapping. A row's quote may also be a listed ERC-20 (docs 172-176) | Drop the WETH and unwrap logic |
| **The Router02 shape** | `router.js:20-79`; `routerRequiresDeadline` | SwapRouter or SwapRouter02 chosen per config, with differing recipient sentinels | `LaunchRouter.swapExactIn({key, zeroForOne, amountIn, minAmountOut, recipient, deadline})`; recipient = router reverts `InvalidRecipient` (docs 601-619). Universal Router only for multi-hop or exact output, and its build takes `minHopPriceX36` (docs 621-639) | Rewrite `router.js` around LaunchRouter |
| **`amountOutMinimum` 0** | `router.js:29-32`; `prepareSell.js:12-18` | Buys are signed before the pool exists, so there is nothing to quote; the cap bounds the damage | Buys go out after the pool exists, so they can be quoted (`quoteExactIn` as an `eth_call`, docs 564-575). A send waits public in the inbox and the few parties with sequencer access "could trade ahead of it" (docs 2179-2181). The anti-snipe rate falls each second (docs 1114-1127) | Quote, then set `minAmountOut`; revisit the sell's zero floor |
| **`BUY_GAS_LIMIT` 400,000** | `config.js:252-254`; `prepare.js:146` | A buy can't be estimated before its pool exists | A LaunchRouter buy takes about 140-250k gas and a sale 140-210k, about 3k more inside an anti-snipe window (docs 913). Buys are sent after the pool exists, so they can be estimated | Estimate each buy and add a margin; keep 400k only as a ceiling |
| **`ethPrice`** (ETH/USD) | `ethPrice.js`; `routes/launch.js:93-99`; the USD columns in `WalletsPanel.jsx` | Gas and the quote are ETH | Gas is HYPE (docs 2147). `GET https://api.montramarkets.xyz/api/config` gives `quotes[].usd` (HYPE $66.07 on 2026-11-27, source hypercore) | B: switch the source and the names |
| **A 25% fee bump** | `prepare.js:23`; `funding.js:45-46`; `prepareSell.js:84`; `routes/launch.js:107` | Being a block late loses the race | Elysium runs sends in inbox order (docs 2162); "a fee cap of twice the base fee leaves room for the seconds in the inbox; only the base fee is charged" (docs 2271) | Tip 0, max fee 2× base (section 12) |
| **Concurrent bursts** | `fire.js:172`; `fireSell.js`; `funding.js:276-292` | Every wallet broadcasts at once; the sequencer picks the order | 4 on the way and 10 a minute per account; 20 a minute per connection; 200 trades a minute across everyone (docs 2194-2195, 2210, 2229). "One at a time. Send each after the last has landed" (docs 2182) | Pace by connection and by account |
| **No public mempool** | README "Why snipers can't beat the dev buy" | Robinhood is sequencer-ordered; bots react to the pool-creation event | The inbox on HyperEVM is public for the ~30 s a send waits (docs 2179-2181). The first buy is still atomic inside the launch | The first-buy claim holds; the bundle's own sends are visible |
| **Second-tick alignment, multi-path racing, socket warm-up** | `secondtick.js`, `sendrace.js`, `provider.js:7-24` and `warmPool` | Shaves 1-250 ms off a 100 ms-block race | The inbox wait is seconds to minutes | Drop the first two; keep a modest keep-alive agent |

### 5.3 What the Montra docs imply instead

This is a statement of the constraints, not a design:

1. Upload the image, then the metadata document, within about an hour of the launch (docs 792-823).
2. Pick a row: `getConfig(id)` gives `quote`, `totalFeePips`, `earlyBuyFeeStartPips`, `earlyBuyFeeWindow`, `startTick`, `baseSupply` and `enabled`; `getModuleSet(row.moduleSetId).hook` gives the hook (docs 825-837).
3. Predict the token with `predictTokenAddress(dev, salt, configId)`, simulate `launch` as an `eth_call`, check the returned token matches the prediction, and estimate gas (docs 867-878).
4. Send the launch from the dev wallet, since the creator is `msg.sender` (docs 790). A builder code can ride as an ERC-8021 `dataSuffix` (docs 869, 1216-1246). Then wait until it lands. A launch counts as 2 sends against the limits, because it is over 1 KiB (docs 2193).
5. Read `TokenLaunched` (`token`, `poolId`, `firstBuyIn`, `firstBuyOut`; docs 873-878), then the PoolKey and the current buy rate (`LaunchLens.tokenView`; docs 545-562, 1041-1059).
6. For each bundle wallet: `quoteExactIn`, then sign `swapExactIn` with a minimum and a short deadline, and send. Each bundle wallet is its own account sending one buy, so the per-account limits don't bind; the 20-a-minute limit of one connection does (docs 2195).
7. If the row has an anti-snipe window, bundle buys landing 30 s or more after the posted launch pay the falling rate: on a 99%-over-5-minutes row, 79.4% at one minute (docs 312-320, 975). What a buy pays above the pool's fee goes to the pool's creator side (docs 305-307).

`v5/launchBundle.js` (prepare and fire the launch, read the real pool from the receipt, then prepare and fire buys) already has this order, against a v4 launchpad of the same family (section 10.3).

## 6. Wallet roles (`wallets/keystore.js`, `wallets/variants.js`)

`ROLES` (pl `keystore.js:133-176`) is the one gate every wallet passes through. `add()` stores an unknown role as `bundle` (`:398`), and `setRole()` refuses an unknown one (`:734`). `SINGLETON_ROLES` (`:180-203`) allows at most one wallet per role, enforced in `add()` (`:388-390`) and `setRole()` (`:739-741`).

| Role | Owner | Singleton | `ROLES` / `SINGLETON_ROLES` line | Port |
| --- | --- | --- | --- | --- |
| `dev` | v1 launcher: signs the launch, pays the first buy, funds the bundle | yes | 134 / 181 | **keep** |
| `bundle` | v1 bundle wallets | no; `routes/wallets.js` caps each bundle role at 31 (`:38-51`), a pons v2 exemption-list limit | 135 | **keep** (choose a new limit or none) |
| `v2dev`, `v2bundle` | the V2 tab (pons v2, Relay and external funding) | `v2dev` | 136-137 / 182 | drop |
| `distdev`, `distfunding`, `distbundle` | the V2 bundler (distributor strategy) | `distdev`, `distfunding` | 138-140 / 183-184 | drop |
| `v2funding` | legacy; nothing reads it, kept so old keystores stay reachable | yes | 141 / 185 | drop |
| `v3dev`, `v3main`, `v3bundle` | v3 relay chain | `v3dev`, `v3main` | 142-144 / 186-187 | drop |
| `v4master`, `v4seed` | v4 seasoning | none (deliberately not `v4master`) | 145-146 | drop |
| `v5dev`, `v5bundle` | v5 letscash | `v5dev` | 151-152 / 190 | drop |
| `v6dev`, `v6main`, `v6bundle` | v6 letscash relay | `v6dev`, `v6main` | 157-159 / 193-194 | drop |
| `v7dev`, `v7main`, `v7bundle` | v7 flap relay | `v7dev`, `v7main` | 164-166 / 197-198 | drop |
| `v8main`, `v8bundle` | v8 relay transfer | `v8main` | 174-175 / 202 | drop |

`variants.js` maps a launcher to its role pair: `v1 {dev, bundle, dispersers: true}` (`:31`), `v2 {v2dev, v2bundle, false}` (`:36`), `v5 {v5dev, v5bundle, false}` (`:44`). An unknown variant throws (`:57-63`). The frontend's `variant.js` mirrors v1 and v2, and `variant.test.js` compares the shared fields. For Montra, keep `v1` (or collapse the table) with `dispersers: false`; every money path still takes a variant, so collapsing is optional.

The keystore format is chain-agnostic, and a key is a key on any EVM chain. Start montra-launcher with a fresh keystore and passphrase rather than copying `data/wallets*.keystore.json`: an old file would bring the pons wallets, and their dropped roles would be unreachable from the console.

## 7. Environment keys (`config.js`, `.env.example`, other `process.env` reads)

`config.js` reads 83 keys; `.env.example` documents 33 of them and adds `DAPP_HOST` and 42 `TP_*` keys (`evidence/portmap/cfg-keys.txt`, `envexample-keys.txt`). Other modules read some keys directly; those are in the last group. "Keep" means the same meaning; the Montra value is noted where the default changes.

| Key | Read in | Verdict | Montra note |
| --- | --- | --- | --- |
| `DRY_RUN` | config | keep | default `true` |
| `PORT`, `HOST` | config | keep | `3100` / `127.0.0.1`; pick another port if both launchers share a box |
| `RPC_URL` | config | keep | `https://rpc.montramarkets.xyz` (docs 2146); sends must go here |
| `RPC_TIMEOUT_MS` | `evm/provider.js:113` | keep (move into config) | 20 s |
| `CHAIN_ID` | config | keep | `99901` |
| `EXPLORER_URL` | config | keep | no Elysium explorer URL is in Montra's docs; needs a value |
| `FACTORY_ADDRESS` | config | rename → `REGISTRY_ADDRESS` | `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7`; read `factory`, `router`, `lens` from it by name (docs 527-543). A factory override can stay |
| `SWAP_ROUTER` | config | rename → `ROUTER_ADDRESS` (override) | LaunchRouter, normally from the registry |
| `MULTICALL_ADDRESS` | config | keep | same canonical address (docs 1729) |
| `RECEIPT_POLL_MS` | config | keep | 50 → about 1,500 (read budget, docs 2190) |
| `RECEIPT_TIMEOUT_MS` | config | keep | 120 s → several minutes; sends pause after a 3-minute inbox stall (docs 2199) |
| `BUY_GAS_LIMIT` | config | keep | ceiling only; buys are estimated (docs 913) |
| `GAS_BUFFER_ETH` | config | rename → `GAS_BUFFER_HYPE` | resize: 0.0004 was sized for Robinhood ETH; a 250k-gas buy at a 1 gwei cap is 0.00025 HYPE |
| `KEYSTORE_PASSPHRASE`, `KEYSTORE_PATH`, `HISTORY_PATH`, `USERS_PATH`, `ARCHIVE_MAX` | config | keep | |
| `API_KEY`, `ADMIN_USERS` | config | keep | |
| `PONS_IPFS_UPLOAD_URL` | config | rename → `MONTRA_API_URL` | `https://api.montramarkets.xyz` (`/api/metadata/image`, `/api/metadata`) |
| `IPFS_GATEWAY_URL` | config | keep | preview only |
| `PONS_IPFS_ORIGIN` | config | drop | Montra's upload needs no key or Origin (docs 794) |
| `GATEWAY_TIMEOUT_MS` | config | keep, repurposed | today only the Relay run reads it. A Montra launch request that waits for the launch to land and then paces 25 buys can outlast nginx's 180 s, so the launch should run as a job the console polls |
| `PONS_V2_FACTORY`, `HOLDER_FEE_FACTORY` | config | drop | pons v2; holder fees are a Montra launch option (section 11) |
| `DISPERSER_ADDRESSES`, `DISPERSER_ADDRESS` | config | drop | not in `.env.example`, only the README |
| `RELAY_API_URL`, `RELAY_API_KEY`, `RELAY_QUOTE_BATCH_SIZE`, `RELAY_QUOTE_GAP_MS`, `RELAY_QUOTE_RETRIES`, `RELAY_QUOTE_BACKOFF_MS` | config | drop | Relay |
| `V3_RELAY_QUOTE_RETRIES`, `V3_RELAY_QUOTE_BACKOFF_MS`, `V6_…`, `V7_…` (6 keys) | config | drop | |
| `WAIT_FOR_LAUNCH_BLOCK`, `LAUNCH_BLOCK_POLL_MS`, `LAUNCH_BLOCK_WAIT_MS` | config | drop | pons v1 launch-block wait |
| `LAUNCH_ON_FRESH_SECOND`, `LAUNCH_FRESH_SECOND_POLL_MS`, `LAUNCH_FRESH_SECOND_MAX_WAIT_MS` | config | drop | pons v2 second tick |
| `V2_PAIRED_ASYNC_LAUNCH`, `V2_PAIRED_LAUNCH_LEAD_MS` | config | drop | pons v2 paired |
| `V3_KEEP_BACK_MIN_ETH`, `V3_KEEP_BACK_MAX_ETH`, `V3_KEEP_BACK_ETH`, `V3_KEEP_BACK_FLOOR_ETH`, `V3_KEEP_BACK_MAX_SHARE_PCT` | config | drop | v3 |
| `SEASONED_MIN_HOURS` | config | drop | v4 |
| `LETSCASH_*` (14 keys) | config | drop | v5/v6 |
| `FLAP_*` (8 keys) | config | drop | v7 |
| `V3_SWAP_ROUTER`, `V3_QUOTER`, `V3_WETH`, `V3_USDG`, `V3_WETH_USDG_FEE`, `V3_ROUTE_MAX_IMPACT_BPS`, `V3_MAX_HEADROOM_FRAC` | config | drop | v3 routing |
| `DAPP_HOST`, `TP_*` (42 in `.env.example`, more read in `src/tp`) | `server.js:57`, `src/tp/*`, `.env.example:158-290` | later phase | dApp |
| `V3_ROUTE_SLIPPAGE_BPS`, `V3_EXIT_ROUTE_SLIPPAGE_BPS`, `V3_GAS_SPIKE_MARGIN_PCT`, `V3_CYCLE_SELL_MAX_SLIPPAGE_PCT`, `V3_STALE_READ_TRIES`, `V3_STALE_READ_MS`, `V6_PREFLIGHT_TIMEOUT_MS`, `V7_PREFLIGHT_TIMEOUT_MS`, `V4_STORE_PATH` | `src/v3`, `routes/v6-7`, `src/v4` | drop | |
| `DEPLOYER_PRIVATE_KEY`, `SEQUENCER_URL`, `TICK_RACE_KEY`, `TP_SMOKE_*`, `TP_BROWSER_*` | scripts | drop / later | |

Keys a Montra port will probably add: the registry address, the Montra API URL, a fee policy (`MAX_PRIORITY_FEE_WEI = 0`, cap = 2× base), send pacing (per account at most 4 in flight and 10 a minute; per connection 20 a minute; plain transfers 40 a minute across everyone, docs 2194-2214), first-buy, buy and sell slippage, and an optional builder code (docs 1216-1246).

## 8. `frontend/src/App.jsx`: tabs, panels, step flow

**Tabs.** `tab` state (pl `App.jsx:131`, default `'v1'`) picks the role pair (`rolesFor(tab)`) and what renders. `TAB_TITLE` (`:86-95`) names v1-v8. The sidebar (`:781-863`) has a button for each, with v7's commented out. Tabs v3-v8 each render their own console (`V3Console`…`V8Console`, `:956-1003`) and share no state with the rest. v1 and v2 share one panel stack (`:1004-1350`), told apart by `tab` and `rolesFor`.

**Data.** App loads `/health`, `/wallets` (with `?pairToken=` on a paired launch), `/configs` and `/launches?variant=` (`:343-366`), and `/v2/configs` on the v1 and v2 tabs (`:417-428`). It owns `rows` (per wallet: fund amount, buy mode, buy amount). Panels push values up: `LaunchForm` sends `onSizing` (protocol, config, dev buy) and `onDraft` (name, symbol, logo). App computes the bundle's share of supply with `shared/bundleShare.js`.

**The panel stack on the v1 tab, in render order:**

| Order | Component | Step key | v1? | Port |
| --- | --- | --- | --- | --- |
| - | `BundlerV2Panel` (`:1025-1061`) | - | hidden (`SHOW_V2_BUNDLER=false`) | drop (v2 distributor) |
| - | `Sequence` + `Guide` (`:1071`, `:1081`) | the strip | yes | keep |
| - | `QuotePanel` (`:1087`) | `quote` | v2 tab only | drop (a Montra quote picker could come back later) |
| - | quote-change `Modal` (`:1114`) | - | when a pair changes | drop with pairs |
| 1 | `DevWalletPanel` (`:1179`) | `dev` | yes | keep |
| 2 | `DispersersPanel` (`:1188`) | `disperser` (optional) | yes | drop |
| 3 | `WalletsPanel` (`:1197`) | `wallets` | yes | keep, trimmed |
| 4 | `FundPanel` (`:1211`), including the **Sweep** button (pl `FundPanel.jsx:500-530`) | `fund` | yes | keep, rewritten for paced direct funding |
| - | `ExternalFundPanel` (`:1225`) | - | v2 tab only | drop |
| - | `PairSwapPanel` (`:1239`) | `swap` | only on a paired launch on the v2 tab | drop |
| 5 | `LaunchForm` (`:1261`): fields, **Preflight**, arm switch, **LAUNCH + BUNDLE** confirm | `launch` | yes (posts to `/v2/*`) | keep, rewritten |
| - | `ResultPanel` (`:1293`) | unnumbered | yes | keep |
| 6 | `SellPanel` (`:1303`) | `sell` | yes | keep |
| - | `HolderFeesPanel` (`:1318`) | - | v2 tab only | later phase |
| - | `HistoryPanel`, `ActivityPanel` (`:1339`, `:1344`), `Toaster` | - | yes | keep |

**Step flow.** `stepOrder()` (pl `quoteAsset.js:48-71`) filters `ALL_STEPS = [quote, dev, disperser, wallets, fund, swap, launch, sell]`. The v1 tab has dispersers and no quote step, so its plan is **dev → disperser (optional) → wallets → fund → launch → sell**. The fund step's panel also holds the sweep, and the launch step's form holds Preflight and LAUNCH + BUNDLE. The v2 tab's plan is quote → dev → wallets → fund → [swap] → launch → sell. Each station's `done`, `detail` and one-line need come from `fullPlan` (`App.jsx:530-646`) and `stepNeed()` (`quoteAsset.js:227`). The requested shape, wallets → fund → launch (preflight, then launch + bundle) → sell → sweep, maps onto these as: steps 1 and 3, step 4, step 5 (Preflight button, then confirm), step 6, and the sweep button in step 4. For Montra, drop the disperser step, and add a "wait for the launch to land, then buy" state between launch and sell, because the bundle no longer fires inside the launch request.

## 9. Out-of-scope hook points (removal checklist)

Everything below is where Relay, v3, v4 (seasoning, including the seasoned-wallet handoff), v5, v6, v7, v8, v2 or the dApp reach into a file that ports. Deleting these lines and the directories they name removes those tabs cleanly; the out-of-scope modules import the core, never the other way round, except at the points listed.

**`backend/server.js`**: requires `routes/distributor` (`:16`), `v3` (`:20`), `v4` (`:21`), `v5` (`:22`), `v6` (`:23`), `v7` (`:27`), `v8` (`:31`), `holderFees` (`:36`, later), `tp` and `hostGate` (`:40-41`, later), `v4/runner` (`:42`). The host gate is mounted at `:57` (later) and `/api/tp` at `:88` (later); the routers at `:92-99`; `v4Runner.resumeAll()` at `:134-151`; the v6 allowlist warm-up through `evm/v5/factory.warmLegitSets()` at `:153-160`.

**`backend/src/wallets/keystore.js`**: `ROLES` entries at `:136-175` and `SINGLETON_ROLES` entries at `:182-202` (section 6), and the role comments at `:103-132`.

**`backend/src/wallets/variants.js`**: `v2` (`:36`), `v5` (`:44`), the `dispersers` flag (`:31`, `:82-85`).

**`backend/src/config.js`**: `v2FactoryAddress` and `holderFeeFactory` (`:37-54`); `disperserAddresses` (`:56-68`); Relay and `gatewayTimeoutMs` (`:70-118`); the v3/v6/v7 retry keys (`:120-132`); the launch-block and fresh-second waits (`:145-175`); the v3 keep-back (`:232-251`); the v2 paired launch (`:256-304`); `seasonedMinHours` (`:306-308`); `letscash` (`:310-357`); `flap` (`:359-403`); `v3Route` (`:405-432`).

**`backend/src/routes/wallets.js`**:
- imports: `store/dispersers` (`:14`), `store/distributors` (`:15`), `evm/disperse` (`:19`), `evm/deploy` (`:20`), `evm/v2/holdings` (`:24`), `swapToPair`, `swapFromPair`, `pairQuote` (`:26-28`), `relay/funding`, `relay/timedFunding` (`:31-32`), `v4/store`, `v4/seasoned` (`:33-34`).
- `MAX_BUNDLE_WALLETS = 31` and `BUNDLE_ROLES` with `v2bundle` (`:38-51`); the pair column of `GET /wallets` (`:91-110`).
- routes: `/wallets/pair-quote` (`:123`), `/wallets/pair-from-balance` (`:140`), `/wallets/claim-seasoned` (`:224-275`, the v4 handoff), `/wallets/swap-to-pair` (`:525`), `/wallets/swap-from-pair` (`:600`), `/v2/relay/*` (`:614-705`), and `/dispersers*` (`:918-1006`).
- `BACKUP_VARIANTS` includes `v2` (`:356`). `/sellable` uses `evm/v2/holdings.findSellable` and `distributorFor()` (`:800-843`).

**`backend/src/routes/launch.js`**: `v2factory`, `prepareV2`, `fireV2` (`:13-15`); `/v2/configs`, `/v2/preflight`, `/v2/launch` (`:180-242`). Keep `APPROVE_GAS` and `SELL_GAS` from `prepareSell` (`:19`) until the sell is rewritten.

**`backend/src/wallets/funding.js`**: `evm/disperse` (`:15`); `resolveDisperser` and `sendViaDisperser` (`:115-160`); the disperser branches of `disperse()` (`:172-176`, `:186-187`, `:222-274`); the pair-balance read (`:98-112`).

**`backend/src/bundle/prepareSell.js`**: `evm/v2/holdings` (`:50`), `evm/v2/curve` (`:51`), `prepareV2.toSignable` (`:57`, a 4-line helper worth inlining), and the v2 curve route.

**`backend/src/bundle/fire.js`**: `evm/blocknumber` and `bundle/blockwait` (D).

**`shared/bundleShare.js`**: `shareV2`, `pairedLaunchConfig`, `hasPairEconomics` (pons v2 curve and pairs).

**`frontend/src/App.jsx`**:
- imports: `pairAssets` (`:13`), `pairCurve` (`:16`), the pair helpers of `quoteAsset` (`:21-30`), `QuotePanel` (`:33`), `PairSwapPanel` (`:42`), `DispersersPanel` (`:43`), `HolderFeesPanel` (`:47`, later), `BundlerV2Panel` (`:50`), `ExternalFundPanel` (`:51`), `V3Console` to `V8Console` (`:56-69`).
- `TAB_TITLE` (`:86-95`); `SHOW_V2_BUNDLER` and `mode` (`:123-124`); `configV2` (`:176`) and its `/v2/configs` effect (`:417-428`); the sidebar buttons v2-v8 (`:798-858`); the render branches (`:956-1003`); the panels at `:1025-1061`, `:1087`, `:1114`, `:1188`, `:1225`, `:1239`, `:1318`.

**`frontend/src/components/WalletsPanel.jsx`**: `/v4/seasoned` and `/wallets/claim-seasoned` (`:366-418`, the v4 handoff); `/wallets/pair-quote` (`:299`, `:334`), `/wallets/swap-to-pair` (`:614`), `/wallets/pair-from-balance` (`:732`), and the `pairCurve`/`pairBalance` pair logic.

**`frontend/src/components/FundPanel.jsx`**: Relay timed and untimed funding, interleaved with the v1 path behind `isV2` (around `:90-112`, `:164-266`, `:303-345`, `:350-482`, `:540-730`), with `timedRate.js` and `quoteWindow.js`.

**`frontend/src/components/LaunchForm.jsx`**: the protocol selector (`:95-101`, `:344-356`), the v2 request body (`:217-245`) and the exemption limit (`:49`, `:300-322`).

**`frontend/src/components/backupScope.js`, `variant.js`**: the `v2` variant.

**Root and frontend `package.json`**: scripts `v2:watch`, `v2:simulate`, `v4:simulate`, `latency`, `burst`, `pairs`, `tick-race`, `inclusion`, `rescue`, `deploy` and `tp:*`; the dApp half of `frontend`'s `build`; dependencies `lightweight-charts`, `three`, `@fontsource-variable/space-grotesk` (dApp), `solc` (deploy) and `@noble/curves` (tp script).

**Out-of-scope directories, for scale** (source and tests): v3 34 files / 11,900 lines; v4 35 / 11,933; v5 42 / 15,731; v6 24 / 5,361; v7 26 / 6,363; v8 20 / 4,979; `relay/` 4 / 1,669; the v2 files of section 10 about 14,300.

## 10. v2 and v5: what they are and what generalizes

A custom distributor or disperse contract can't be sent through the Montra RPC, which carries only Montra's own transactions (docs 2164-2173). Deploying or calling one would mean signing the Elysium transaction and posting it to the inbox on HyperEVM yourself (docs 2265-2289), outside this project's send path.

### 10.1 The V2 bundler (distributor strategy): **D**

`routes/distributor.js` (476), `evm/distributor.js` (356), `store/distributors.js` (76), `contracts/BundleDistributor.sol` (376), `BundlerV2Panel.jsx` (974) and `scripts/rescue-distributor.js` (132); roles `distdev`, `distfunding` and `distbundle`.

What it is: launch on the **pons v1** factory with no dev buy, wait for the snipers to sell (every observed hold was under 68 s), then buy once through an owner-only contract that splits the tokens across about 30 wallets in the same transaction. The contract exists because PonsLauncherToken caps pool-to-address buys, so routing one buy through a contract and fanning it out avoids each wallet's cap (pl `BundleDistributor.sol:6-30`). Its header also gives removing the disperser fingerprint as a reason (pl `routes/distributor.js:16-24`).

pons/Robinhood-specific: all of it. The pons v1 factory, the token's `_isPairPool` cap logic, WETH, and v1 has been disabled since 2026-08-12.

Generalizes: nothing. Montra has no per-wallet cap to route around, and the contract could not be sent through the Montra RPC.

### 10.2 The pons v2 protocol: **D**, with four patterns worth lifting

`evm/v2/*` (abi, curve, factory, holderFees, holdings, pairTokens: 2,506 source lines), `bundle/prepareV2.js` (684), `bundle/fireV2.js` (742), `bundle/secondtick.js` (273), `bundle/pairQuote.js` (449), `bundle/swapToPair.js` (562), `bundle/swapFromPair.js` (526), routes `/v2/*`, and in the frontend `QuotePanel`, `ExternalFundPanel`, `PairSwapPanel`, `pairAssets.js`, `pairCurve.js`, and parts of `pairBalance.js` and `quoteAsset.js`.

What it is: pons's second factory. A launch creates a bonding curve holding the whole supply and graduates to a Uniswap v4 pool at 4.2 ETH. `launchToken` takes up to 32 addresses exempt from an opening snipe tax (99%, decaying over about 3 s, stepped on whole seconds); 31 through the forwarder's `launchAndBuy`. `TokenParams.salt` makes the curve address predictable. Launches can be quoted in approved ERC-20s (SPCX, NVDA and other RWAs, USDG), which bundle wallets first buy through SwapRouter02 + QuoterV2, two hops through USDG.

pons/Robinhood-specific: the exemption list and its 31/32 limit, the whole-second tax and `secondtick.js`, the curve math, the forwarder, `PonsV2LaunchDeployer`, `pairTokenEconomics`, and the swap-to-pair route through USDG.

Generalizes, by pattern, not by copying:

1. **Cross-check the predicted address against a static call of the real launch** before signing anything (pl `evm/v2/factory.js:1-20`, `prepareV2.js:3-20`). Montra's `launch` returns `(token, poolId)` (docs 1395), so the same two-derivation check applies.
2. **Fail-safe plus a fire-time re-check.** Refuse to sign when the launch will not simulate (v1 already mirrors this, `prepare.js:106-121`). `fireV2.js` re-simulates just before sending and aborts on a definite revert, with a hard time cap.
3. **The `/sellable` provenance gate** (`evm/v2/holdings.js:1-60`): list only tokens *launched by this account* (live keystore plus archive) *and held by its bundle*, history first, then a bounded log scan, batched through Multicall3. On Montra the record to check is `TokenLaunched` with its indexed `creator` (docs 1881-1890) and `LaunchLens.tokenView`, with the hook checked by `isKnownHook` (docs 449-470).
4. **The quote-asset station** (`quoteAsset.js`, `QuotePanel.jsx`): Montra also launches against listed ERC-20 quotes (docs 172-176). The separate swap-to-pair step does not carry over: the RPC only carries a Universal Router `execute` that really trades a Montra pool (docs 2168). A quote-paired bundle buy would be one multi-hop `execute`, HYPE → quote → token (docs 740-762).

### 10.3 v5 (letscash): **D**, and the closest template for the C rewrite

`backend/src/v5/*`, `evm/v5/factory.js` (866), `evm/v5/swap.js` (818), `routes/v5.js` (1,277) and `frontend/src/v5/*`: 42 files, 15,731 lines with tests.

What it is: a bundler for letscash.fun (CashCat), a Uniswap v4 launchpad on Robinhood Chain. A launch mints a fixed supply into one locked v4 pool with an atomic `firstBuyIn` (`v5/launch.js`, which also reconciles a launch that was sent but not confirmed). The bundle is either the first-buy tokens fanned out by plain transfers (`v5/bundle.js`), or each wallet buying from the real pool after the launch confirms (`v5/buy.js`, chained by `v5/launchBundle.js`). Sells go through the Universal Router and Permit2, three transactions per wallet (`v5/sell.js`). Bundle wallets are funded through Relay solvers so they don't share a visible funder (`v5/relayFund.js`, `relayFundJob.js`); that is link-hiding and out of scope by decision.

pons/Robinhood-specific: the addresses; config ids starting at 1000; the "cc" vanity salt, mined with `mineSalt`; the CashCat hook; the Universal Router's older six-field `ExactInputSingleParams` (`evm/v5/swap.js:66`); USDG; the FAST mode's priority-fee bump; Relay.

Generalizes: the most of any tab. Montra's `LaunchFactory` is the same design family. Its rows carry `moduleSetId`, `quote`, supply, `tickSpacing` and `startTick` (`getConfig`, from `abis.json`); `getModuleSet` gives the hook, `tokenMaster` and `splitterMaster`; `predictTokenAddress` takes a sender and a salt; `launch` returns `(token, poolId)`; and `TokenLaunched` carries `firstBuyIn` and `firstBuyOut`. Tokens are EIP-1167 clones of a published master (docs 1406-1409). And v5's order (launch, confirm, buy against the real pool) is the order the Montra RPC forces.

Lift the structure of `v5/launch.js`, `launchBundle.js`, `buy.js`, `sell.js` and the decode and simulate helpers of `evm/v5/factory.js`, rewritten against Montra's ABIs. Montra's LaunchRouter makes a native buy one call with no Permit2, and a sale an `approve` to the router plus `swapExactIn` (docs 601-619). Montra's deployed Universal Router takes `minHopPriceX36`, so v5's older struct would fail on an ERC-20-quoted pool (docs 636-639). v5's token fan-out sends N token transfers from one account. On Montra a token's own moves are in the low-value lane (docs 2214), and one account may send at most 10 a minute.

## 11. Later phase: the take-profit dApp and holder fees

**Take-profit dApp** (public sell page, keys stay in the visitor's browser, `dapp.rhbond.xyz`):

| Part | Files | Lines (source / tests) |
| --- | --- | --- |
| Backend module | `backend/src/tp/*` (49 files) | 7,965 / 9,736 |
| Router | `backend/src/routes/tp.js` | 252 / 1,498 |
| Frontend | `frontend/src/dapp/*` (97 files), `frontend/dapp/index.html`, `frontend/vite.dapp.config.js`, `frontend/scripts/dapp-size.mjs` | 13,545 / 9,189 |
| Scripts | `backend/scripts/tp-fork-smoke.js`, `tp-account-browser.js`, `scripts/lib/tp*` | 4,413 |
| Deploy | `deploy/nginx-rhbond.conf:128-299` (dApp host, rate limits, CSP) | |
| Env | `DAPP_HOST`, `TP_*` (`.env.example:158-290`) | |

It hooks into the console at `server.js:37-41`, `:57` and `:88`, `vite.config.js` (`DAPP_ENTRY`, `pageConfig`) and the frontend `build` script, and reads `config.js`, `ethPrice.js`, `evm/abi.js` and `evm/provider.js`. `src/tp/isolation.test.js` asserts it cannot reach the keystore. It is pons-specific throughout: the curve and pool venues, a Robinhood sequencer URL, a logo-gateway default led by pons's own, and ERC-20 pair legs. Its sends are signed in the browser, and on Montra they would all have to be trades through Montra pools or Permit2/token approvals to pass the RPC (docs 2164-2171).

**Holder fees** (pons v2): `routes/holderFees.js` (86), `evm/v2/holderFees.js` (375 + 400 lines of tests), `HolderFeesPanel.jsx` (255), `config.holderFeeFactory`. It re-points a launched token's creator fee at a per-token distributor from a pons factory. On Montra this is native and needs no contract of the project's own: name `HOLDERS = address(1)` in `feeRecipients` at launch, alone or as one slot of a 2-4 way FeeSplitter, or call `LaunchHook.updateRecipient(poolId, token)` after the launch (docs 1454-1460). The fee is then locked (docs 287-301). `research/fee-claim/` already recommends a `[HOLDERS 8000, bot 2000]` split on the 1% tier.

## 12. Dependencies

| Package | Declared | Locked | Used by | Port |
| --- | --- | --- | --- | --- |
| `ethers` | `^6.13.5` (backend, frontend) | **6.17.0** | backend everywhere; frontend dApp only | keep, but see below |
| `express` | `^4.21.2` | 4.22.2 | backend | keep |
| `dotenv` | `^16.4.7` | 16.6.1 | `config.js` | keep |
| `solc` | `^0.8.36` | 0.8.36 | `evm/deploy.js` only | drop |
| `@noble/curves` | `1.2.0` | 1.2.0 | `scripts/tp-account-browser.js` only | drop (later phase) |
| `react`, `react-dom` | `^19.2.8` | 19.2.8 | console | keep |
| `framer-motion` | `^13.1.1` | 13.4.0 | console (`Sequence`, `Step`, `App`) | keep |
| `react-icons` | `^5.7.0` | 5.7.0 | console | keep |
| `@fontsource/inter`, `@fontsource/jetbrains-mono` | `^5.3.0` | | console and dApp | keep |
| `@fontsource-variable/space-grotesk` | `^5.3.0` | | not imported by the console | drop |
| `lightweight-charts`, `three` | `^5.2.1`, `^0.186.0` | 5.2.1, 0.186.0 | dApp only (`Chart.jsx`, `EmptyScene.jsx`) | later phase |
| `vite`, `@vitejs/plugin-react` | `^8.1.5`, `^6.0.4` | 8.1.5, 6.0.4 | build | keep, with the pinned rolldown and lightningcss native bindings (README) |
| `concurrently` | `^9.1.2` | 9.2.4 | `npm run dev` | keep |

No package is chain-specific; the chain lives in `config.js` and the code. On ethers 6.17.0 against Elysium:

- **Fees.** `getFeeData()` sets `maxPriorityFeePerGas` from `eth_maxPriorityFeePerGas` and falls back to 1 gwei when that call fails (`node_modules/ethers/lib.commonjs/providers/abstract-provider.js:670`). On Elysium the call returns 0 and the base fee is about 0.5 gwei (`research/fee-claim/findings.md:974-979`). pons-launcher's `getFees()` (pl `evm/fees.js:15`) then fails `fd.maxPriorityFeePerGas` as falsy `0n` and sends a legacy transaction at `eth_gasPrice` (about 1 gwei) plus 25%. If the tip is charged, as `research/fee-claim/findings.md:27` found, that is about 2.5× the base fee; when the priority call fails, ethers' 1 gwei tip does the same. Set `type: 2`, `maxPriorityFeePerGas: 0n` and `maxFeePerGas = 2 × baseFee` explicitly (docs 2271).
- **Batching.** The default `batchMaxCount` is 100 (`provider-jsonrpc.js:66`), and the Montra RPC refuses a batch of more than 50 calls outright (docs 2191). pons-launcher already sets `batchMaxCount: 1` (pl `evm/provider.js:119-122`); keep it at 50 or below. A batch may hold only one send (docs 2238).
- **Retries.** ethers' own 429 handling reads `retry-after` as milliseconds, while Montra sends seconds, and it never retries a `-32005` that arrives on HTTP 200, which is how every send refusal arrives (`research/fee-claim/findings.md:1247`, `:1310`; docs 2218). The project's own retry wrapper has to handle these.
- **Nonces.** Whether the Montra RPC's `eth_getTransactionCount(…, 'pending')` counts its own queued sends is unverified (`research/fee-claim/findings.md:899`). Every money path here reads `pending` and numbers transactions by hand.

## 13. How the tests run

- Backend: `node --test "src/**/*.test.js" "scripts/lib/*.test.js" "scripts/lib/*.test.mjs" "../shared/*.test.js"` (pl `backend/package.json:11`). Frontend: `node --test "src/**/*.test.js"` (pl `frontend/package.json:10`). The root `npm test` runs both. They use the built-in `node:test` runner with `node:assert` and no framework. The quoted glob patterns need Node 21 or later, though `engines` says `>=20`; this box has Node 24.18.0.
- Tests inject their dependencies (provider, keystore, fetch, clock), so none needs a chain. Some write keystores and logs to temporary directories; the ones that don't redirect paths would write under `backend/data`, which is why they were run on a copy.
- Run for this map: the 41 backend and `shared/` test files and 12 frontend test files that exercise in-scope modules, on a copy in the session scratch directory, with `NODE_PATH` at pons-launcher's `node_modules`, `RPC_URL=http://127.0.0.1:9` and `DRY_RUN=true`. **568 of 568 passed** (345 backend and shared, 223 frontend; `evidence/portmap/test-counts-*.txt`). The full suite, including v3-v8 and the dApp, was not run.
- Coverage gaps worth knowing before rewriting: no direct tests for `evm/factory.js` (only through `prepare.test.js`), `evm/router.js`, `evm/abi.js`, `evm/fees.js` or `evm/erc20.js`, and none for any `.jsx` component. `routes/launch.js` has only its lock and `jsonSafe` tested.

| Test class | Files | Cases | What happens to them |
| --- | ---: | ---: | --- |
| tests of A modules | 10 | 82 | copy |
| tests of B modules | 18 | 224 | rename and trim |
| tests of C modules | 11 | 119 | rewrite with the module |
| v2, disperser or Relay behaviour inside kept modules (`wallets.pairColumn`, `wallets.quotePacing`, `funding.disperse`, `bundleShare.pair`, `bundleShare.erc20`) | 5 | 30 | drop |
| tests of D modules (`blockwait`, `secondtick`, `disperse`, `sendrace`, `dispersers`, `pairCurve`, `quoteWindow`, `timedRate`, `pairAssets`) | 9 | 113 | drop |
| **Total** | **53** | **568** | |

## 14. Rebrand inventory

How it was counted (`evidence/portmap/strings.js`): `pons` counts case-insensitive matches not preceded by a letter, so `pons-launcher`, `PonsLaunchFactory` and `SHOW_PONS_V1` count but "responsive" does not; `ponsfamily` is counted separately. `ETH` counts the word on its own, whose every use in these files is the gas token or the native quote; the next column counts the same word on non-comment lines (UI text, log lines, errors). `eth identifiers` counts identifiers with an `eth` word in them (`amountEth`, `GAS_BUFFER_ETH`, `ethPrice`, `/eth-price`); JSON-RPC names like `eth_call`, and ethers' `formatEther`/`parseEther`, are excluded. `WETH` is case-insensitive. Files with no matches are omitted. Examples for every file are in `evidence/portmap/strings.json`.

| File | Class | pons | ponsfamily | Robinhood | rhbond | ETH (word) | ETH outside comments | 4663 | WETH | eth identifiers |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `backend/server.js` | B | 11 | 0 | 0 | 2 | 2 | 0 | 0 | 0 | 0 |
| `backend/package.json` | B | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/.env.example` | B | 7 | 4 | 3 | 5 | 4 | 0 | 1 | 0 | 6 |
| `backend/src/config.js` | B | 11 | 3 | 4 | 0 | 18 | 0 | 4 | 9 | 16 |
| `backend/src/ethPrice.js` | B | 0 | 0 | 1 | 0 | 4 | 1 | 0 | 0 | 4 |
| `backend/src/evm/abi.js` | C | 4 | 0 | 1 | 0 | 0 | 0 | 0 | 4 | 0 |
| `backend/src/evm/blocknumber.js` | D | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/evm/deploy.js` | D | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 |
| `backend/src/evm/erc20.js` | A | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 5 |
| `backend/src/evm/factory.js` | C | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/evm/provider.js` | C | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/evm/router.js` | C | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 7 | 2 |
| `backend/src/evm/rpcurl.js` | A | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/bundle/prepare.js` | C | 0 | 0 | 0 | 0 | 6 | 4 | 0 | 0 | 12 |
| `backend/src/bundle/fire.js` | C | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 6 |
| `backend/src/bundle/blockwait.js` | D | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/bundle/prepareSell.js` | C | 4 | 1 | 0 | 0 | 7 | 4 | 0 | 1 | 6 |
| `backend/src/bundle/fireSell.js` | C | 1 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 25 |
| `backend/src/ipfs/upload.js` | C | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/routes/launch.js` | B | 4 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 6 |
| `backend/src/routes/wallets.js` | B | 4 | 0 | 0 | 0 | 19 | 7 | 0 | 0 | 22 |
| `backend/src/store/activity.js` | A | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/src/store/history.js` | A | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 4 |
| `backend/src/wallets/keystore.js` | B | 1 | 0 | 1 | 0 | 3 | 0 | 0 | 0 | 0 |
| `backend/src/wallets/variants.js` | B | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| `backend/src/wallets/funding.js` | C | 1 | 0 | 0 | 0 | 5 | 2 | 1 | 0 | 11 |
| `backend/scripts/archive.js` | A | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/scripts/wallets.js` | B | 0 | 0 | 0 | 0 | 3 | 3 | 0 | 0 | 0 |
| `backend/scripts/latency.js` | D | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/scripts/burst.js` | D | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `backend/scripts/inclusion.js` | D | 0 | 0 | 2 | 0 | 7 | 5 | 0 | 0 | 0 |
| `backend/scripts/tick-race.js` | D | 0 | 0 | 0 | 0 | 3 | 2 | 0 | 0 | 0 |
| `backend/scripts/deploy-contract.js` | D | 0 | 0 | 0 | 0 | 3 | 3 | 0 | 0 | 0 |
| `contracts/Disperse.sol` | D | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| `shared/bundleShare.js` | C | 2 | 0 | 0 | 0 | 29 | 3 | 0 | 0 | 26 |
| `deploy/nginx.conf` | B | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `deploy/nginx-rhbond.conf` | B | 4 | 0 | 0 | 31 | 0 | 0 | 0 | 0 | 0 |
| `ecosystem.config.js` | B | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `package.json` | B | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/package.json` | B | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/index.html` | B | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/vite.config.js` | B | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/main.jsx` | B | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/App.jsx` | B | 6 | 0 | 0 | 1 | 32 | 15 | 0 | 0 | 19 |
| `frontend/src/ThemeToggle.jsx` | B | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/api.js` | B | 3 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/styles.css` | A | 2 | 0 | 0 | 0 | 5 | 4 | 0 | 0 | 0 |
| `frontend/src/components/Address.jsx` | A | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| `frontend/src/components/DevWalletPanel.jsx` | B | 0 | 0 | 0 | 0 | 11 | 9 | 0 | 0 | 5 |
| `frontend/src/components/FundPanel.jsx` | C | 0 | 0 | 0 | 0 | 14 | 9 | 0 | 0 | 5 |
| `frontend/src/components/Guide.jsx` | B | 1 | 1 | 0 | 0 | 4 | 4 | 0 | 0 | 0 |
| `frontend/src/components/HistoryPanel.jsx` | B | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 2 |
| `frontend/src/components/LaunchForm.jsx` | C | 10 | 0 | 0 | 0 | 29 | 20 | 0 | 0 | 18 |
| `frontend/src/components/LogoField.jsx` | B | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/components/ResultPanel.jsx` | B | 0 | 0 | 0 | 0 | 2 | 2 | 0 | 0 | 3 |
| `frontend/src/components/SellPanel.jsx` | B | 0 | 0 | 0 | 0 | 6 | 3 | 0 | 0 | 3 |
| `frontend/src/components/Sequence.jsx` | A | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/components/Toaster.jsx` | A | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `frontend/src/components/WalletsPanel.jsx` | C | 0 | 0 | 0 | 0 | 180 | 121 | 0 | 0 | 123 |
| `frontend/src/components/autoFill.js` | B | 0 | 0 | 0 | 0 | 31 | 7 | 0 | 0 | 23 |
| `frontend/src/components/fundShortfall.js` | A | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 6 |
| `frontend/src/components/pacedFunding.js` | B | 0 | 0 | 0 | 0 | 2 | 2 | 0 | 0 | 3 |
| `frontend/src/components/pairBalance.js` | B | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| `frontend/src/components/quoteAsset.js` | B | 0 | 0 | 0 | 0 | 42 | 22 | 0 | 0 | 14 |
| `frontend/src/components/quoteWindow.js` | D | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 0 |
| `frontend/src/components/pairCurve.js` | D | 0 | 0 | 0 | 0 | 12 | 1 | 0 | 0 | 8 |
| `frontend/src/components/DispersersPanel.jsx` | D | 0 | 0 | 0 | 0 | 3 | 2 | 0 | 0 | 2 |
| `frontend/src/pairAssets.js` | D | 1 | 0 | 0 | 0 | 5 | 1 | 0 | 0 | 1 |
| **Total** | | **109** | **14** | **17** | **41** | **517** | **258** | **7** | **21** | **386** |

Examples:

- `pons`: `name: 'pons-launcher'` (pl `server.js:69`); log prefixes `[pons-launcher]` in `server.js`, `fire.js`, `fireSell.js`, `routes/wallets.js:311,393`, `keystore.js:532`, `funding.js:273`, `activity.js:102`, `archive.js:184`; storage keys `pons-launcher.apiKey` (`api.js:17`), `pons-launcher.theme` (`main.jsx:24`, `ThemeToggle.jsx:17`), `pons-guide-open` (`Guide.jsx:12`); the window event `pons:notice` (`api.js:54`, `Toaster.jsx:30`); the framer `layoutId="pons-here"` (`Sequence.jsx:39`); the Vite plugin `pons-shared-commonjs` (`vite.config.js:22`); the sidebar brand `pons·launcher` (`App.jsx:785`); `auth_basic "pons-launcher"` (`deploy/nginx*.conf`).
- `ponsfamily`: the package descriptions; the IPFS worker and its spoofed Origin (`config.js:212-226`, `.env.example:28-35`, `upload.js:3`); "Sell it manually, or on ponsfamily.com" (`prepareSell.js:208`); `Guide.jsx:43`.
- `Robinhood`: `rpcUrl` and `explorerUrl` defaults (`config.js:28-30`); `.env.example:12-15`; comments in `abi.js`, `blocknumber.js`, `provider.js`, `rpcurl.js`, `keystore.js:417`, `ethPrice.js:7`; the sequencer URLs in `scripts/inclusion.js:59-60`.
- `rhbond`: `DAPP_HOST` default `dapp.rhbond.xyz` (`server.js:57`); `deploy/nginx-rhbond.conf` (31, all server names and certificate paths); comments in `api.js:15`, `App.jsx:385`.
- `4663`: `CHAIN_ID=4663` (`.env.example:14`); `chainId: num(process.env.CHAIN_ID, 4663)` (`config.js:29`); comments citing measurements (`erc20.js:75`, `funding.js:81`). The string also appears in 32 test files, five of them in scope (`prepare.test.js`, `prepareSell.test.js`, `fireSell.test.js`, `evm/provider.test.js`, `bundleShare.pair.test.js`); the table above counts source files only.
- `WETH`: `router.js` and `abi.js` (the sell's unwrap); `config.js` (`v3Route.weth` and the flap comments, all in dropped blocks); `prepareSell.js:402`.
- `ETH` and eth identifiers: concentrated in `WalletsPanel.jsx` (180 words, 121 in UI text; 123 identifiers), `App.jsx`, `LaunchForm.jsx`, `quoteAsset.js`, `autoFill.js`, `shared/bundleShare.js` and `routes/wallets.js`. The commonest identifiers are `amountEth` 40, `balanceEth` 32, `devBuyEth` 31, `totalEth` 20, `ethTotal` 17, `ethReceived` 10, `finalEth` 10, `ethIn` 9, `gasReserveEth` 9, `ethPrice` 8, `sellGasEth` 8, `swapEth` 8.

`amountEth`, `balanceEth`, `devBuyEth`, `totalBuyEth`, `buyGasEth`, `sellGasEth` and the `/eth-price` route are wire format between the console and the API. Rename them in both halves and their tests at once, or keep them as internal names and change only what the operator sees.
