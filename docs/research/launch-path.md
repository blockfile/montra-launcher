# Launching a token on Montra from a backend console

Checked 2026-11-27, read-only, for "montra-launcher", the port of `D:\projects\pons-launcher` to Montra. Nothing was signed, sent or POSTed. Elysium head was about 11.63-11.64M. Docs and ABIs were re-downloaded on the day and are byte-identical to `docs/montra/` ([out/docs_diff.txt](evidence/launch/out/docs_diff.txt)), so the line numbers cited are current.

## Bottom line

A launch is a single call: `LaunchFactory.launch(LaunchParams)` (selector `0x579ba2d5`) on the factory the registry names (`0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15`). The console sends it from a plain EOA as an ordinary type-2 transaction addressed to the factory. That is the only launch shape the Montra RPC carries; it refuses EIP-7702 transactions, senders with code, Safes and launcher contracts.

- **The row sets the terms.** Fee tier, quote asset and anti-snipe window are not separate fields. Together they are one row (`configId`) of a 406-row menu, which the console must read live. HYPE at 1% with no window is row 0.
- **Paying.** The launch fee is 0 today. On a HYPE row, `msg.value` must equal the fee plus the first buy exactly. On an ERC-20 row, the factory pulls the first buy through an allowance.
- **Everything is predictable before sending.**
  - The token is a CREATE2 EIP-1167 clone, salted by `keccak256(abi.encode(sender, salt))`.
  - The `poolId` is the hash of a pool key whose fields are all known in advance.
  - A splitter is a CREATE2 clone salted by the `poolId`.

  All three derivations match LiquidV, HUNG and every simulation. So follow-on buys can be built, and their exact outputs computed, before the launch lands.
- **The creator's first buy is the special case.** It lands before anyone can trade, it is exempt from the anti-snipe fee, its output is deterministic, and it has no cap.
  - The same 1 HYPE buy returned identical output on rows with no window, a 5 s window, a 5 min window and a 30 min window.
  - A 20,000 HYPE first buy simulated to 99.8% of supply.
- **Gas.** Simulated: 1.05M with no first buy, 1.19M with a 1 HYPE first buy, and 1.30M / 1.44M for a [HOLDERS 8000, bot 2000] split without / with the buy. At today's 0.5 gwei base fee and zero tip that is $0.03-0.05, and Elysium adds no L1 charge.
- **Metadata** is two unauthenticated POSTs to `api.montramarkets.xyz`, which return content-addressed `ipfs://` URIs.
- **The ERC-8021 builder suffix** is optional and the factory ignores it. It earns nothing on the console's own launches.
- **Untested:** whether the Montra RPC actually carries a launch rests on the docs alone, because nothing was sent.

---

## 1. The launch call

### Answer

**Contract.** Read the factory from the registry as `get("factory")`. Today it is the UUPS proxy `0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15`. Its implementation is `0x54b5b72311fA360CD827ccAF2835BFBa44F63840`, unchanged since LiquidV's launch at block 3,723,601 (s05). There is one module set:

| Part | Address |
| --- | --- |
| Hook | `0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC` |
| Token master | `0x10B0292Fb853966d3039D80BbEF98B1A9507F55F` |
| Splitter master | `0x02590b55416E03FE7a3413b4e8A6BbD7E9326A6B` |

**Signature (ABI):**

```
launch((string name, string symbol, string metadataURI,
        (string logo, string description, (string telegram, string twitter, string discord, string website, string extra) socials) profile,
        uint256 configId, uint256 supply, bytes32 salt, address[] feeRecipients, uint16[] feeShares,
        uint256 firstBuyAmount, uint256 firstBuyMinOut,
        (uint256 deadline, uint8 v, bytes32 r, bytes32 s) permit) p)
  payable returns (address token, bytes32 poolId)          // selector 0x579ba2d5
```

**Fields and allowed values:**

| Field | Allowed values (contract, verified by simulation) | Notes |
| --- | --- | --- |
| `name`, `symbol` | Any non-empty string. Empty reverts `EmptyString()`. | Fixed forever. The site caps name at 48 characters and symbol at 16, and refuses look-alikes of "MONTRA". The contract has no length cap. |
| `metadataURI` | Any string. Use the `ipfs://` URI from the metadata POST (Q3). | It answers `contractURI()`, `tokenURI()` and `metaURI()`. Fixed forever. |
| `profile` | `logo` (the image's `ipfs://` URI), `description`, and `socials {telegram, twitter, discord, website, extra}`. Set `extra` to `""`. | Kept on chain and read through `getTokenInfo()`. Site caps: description 600 characters / 1,200 bytes; each link 256 characters / 512 bytes; the logo and metadata URIs 512 bytes each. |
| `configId` | An id below `configCount()` (406) whose row has `enabled`. Otherwise `InvalidConfigId()` or `ConfigDisabled()`. | **The row fixes the quote, the tier and the anti-snipe window together** (see the menu below). |
| `supply` | `0` for the row's 1e9 tokens, or whole tokens × 1e18 between 1e9 and 1e15. Otherwise `SupplyOutOfRange(supply)` or `SupplyNotWholeCoins(supply)`. 1e15 simulated OK. | The opening market cap stays the same within about 1% (docs 1402). |
| `salt` | Any `bytes32`. Reusing a salt from the same sender reverts `FailedDeployment()`, because the address is taken. | The site uses 32 random bytes. |
| `feeRecipients`, `feeShares` | See "Fee route" below. | |
| `firstBuyAmount` | Quote base units, fee included. `0` for none. No cap. | |
| `firstBuyMinOut` | The fewest tokens accepted. If the buy returns less, the launch reverts `FirstBuySlippage(received, minimum)`. | |
| `permit` | All zero for none. Otherwise an EIP-2612 signature for an ERC-20 first buy. A bad one reverts `PermitFailed()`. | `deadline` here is the signature's expiry only. |

There is **no launch deadline** and no other field: `LaunchParams` has exactly 12 fields (docs 841, 1609-1624). A signed launch never expires on chain. Because the first-buy price is fixed (see below), landing late doesn't change what the buy gets, but it does move the start of the anti-snipe window.

**The menu, read live (s01).** There are 406 rows and 405 are enabled. Row 80, KNTQ 1% with special terms, is disabled. All rows use module set 0, tick spacing 200, a 1e9 base supply, graduation at 28,200 ticks, the LP line at 49,600 ticks, a 3,600 s stream and a 25 bps push bounty. They are identical to the 2026-11-27 snapshot.

- **Tiers** (total / floor / protocol / LP, in pips): 1% 10,000 / 10,000 / 4,000 / 1,000; 2% 20,000 / 11,000 / 4,000 / 3,000; 3% 30,000 / 13,000 / 4,000 / 5,000; 5% 50,000 / 18,000 / 4,000 / 10,000; 10% 100,000 / 18,000 / 4,000 / 10,000. Five tiers exist, including **3%** (docs 164, 1430).
- **Anti-snipe windows.** Each quote × tier has a row with no window, plus rows starting at 99% that fall over 5 s, 10 s, 30 s, 60 s, 300 s, 900 s or 1,800 s. EQANT has no window rows.
- **HYPE row ids:**
  - 1%: 0 (none), 5, 10, 15, 20, 25, 30, 35 (5 s to 1,800 s).
  - 2%: 1, 6, 11, … 36.
  - 3%: 2, 7, … 37.
  - 5%: 3, 8, … 38.
  - 10%: 4, 9, … 39.
- **Other quotes, 1% with no window:** MONTRA 366, wNVDAx 81, KNTQ 40, wSPYx 86, wQQQx 91, EQSPCX 96, EQTSLA 101, xyz:NVDA3L 106, xyz:ANT3L 321, EQANT 361.
- **Window rows for other quotes are not on a regular grid.** For example, wNVDAx's window rows start at 111. Look rows up; never compute an id.
- **Listed quotes** (`QuoteRegistry.count()` is 11, all enabled): HYPE (native, `0x0`), KNTQ, wNVDAx, wSPYx, wQQQx, EQSPCX (8 decimals), EQTSLA (8), xyz:NVDA3L, xyz:ANT3L, EQANT (8) and MONTRA (`0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327`, the registry's `montra`).

**Fee route.** This is `feeRecipients` and `feeShares` (docs 287-301, 1456; s04 and c4).

| Route | `feeRecipients` / `feeShares` | Result |
| --- | --- | --- |
| Creator | `[]` / `[]` | The recipient is `msg.sender`. It can lower the fee to the floor, lock it, or hand it on. |
| One address | `[X]` / `[10000]` | X holds the stream and the fee lever. Any share other than 10,000 reverts `InvalidFeeRoute()`. |
| Holders | `[0x…0001]` / `[10000]` | The token itself takes the stream. `feeLocked` is set from birth. |
| Split | 2-4 addresses / shares, each above 0, summing to 10,000, no duplicates | A FeeSplitter clone is deployed in the launch and `feeLocked` is set. HOLDERS (`0x…01`) may be one slot, and slot order doesn't matter. Otherwise the splitter reverts `InvalidRecipients()`. |
| Mismatched array lengths | | `InvalidFeeRoute()` |
| Refused recipients | the hook, factory, PoolManager, protocol vault, the row's quote, another launch's token or splitter | `InvalidFeeRecipient()`. On a HYPE row, `0x0` is the quote, so it gets `InvalidFeeRecipient`. On an ERC-20 row, `0x0` in a split gets `InvalidRecipients`, and `[0x0]` alone gets `InvalidFeeRoute` (s05). |
| Accepted although the money is lost | `0x…dEaD`, any contract such as LaunchRouter | These launch fine (s04, c4). The console has to refuse them itself. |

**Launch fee:** `launchFee()` is **0** at block 11,639,009. The fee goes to `launchFeeRecipient()`, the protocol vault `0x775f…a68E`. The owner (`0x2121…3cf4`) can change it at any time with `setLaunchFee`, so read it right before each launch.

**How the first buy is paid** (docs 841, 1399; s04):
- **HYPE row:** `msg.value` must be exactly `launchFee + firstBuyAmount`. One wei more, or 0 when a first buy is set, reverts `IncorrectValue()`.
- **ERC-20 row:** `msg.value` must be exactly `launchFee`. Even 1 wei more reverts `IncorrectValue()`. The factory pulls `firstBuyAmount` from the sender, so the sender first approves the factory, or passes `permit`. Both routes were simulated from real holders that already had an allowance to the factory:
  - MONTRA, row 366: 1 MONTRA bought 1,379.65 tokens, 1,257,994 gas.
  - KNTQ, row 40: 1,260,876 gas.
  - With no allowance, the quote token's own error comes back, for wNVDAx `Error("ERC20: insufficient allowance")`.
- **Who gets the tokens:** always `msg.sender`, through a Transfer from the PoolManager to the creator (s06, receipt of `0x52f3ac13…`).
- **The fee on it:** `firstBuyAmount` includes the pool fee. On row 0, 0.01 of each 1 HYPE goes to the hook: 0.004 to the protocol and 0.006 to the creator side below the LP line.
- **Output today:** 1 HYPE on row 0 buys exactly **22,884,051.052987442311586436** tokens, 2.29% of supply.

**Anti-snipe exemption: yes, verified.** Docs 305, 1174 and 1435 say the factory's own swap inside the registering transaction is exempt, and nothing else is. Simulated: the same 1 HYPE first buy returned the identical 22,884,051.05 tokens on row 0 (no window), row 5 (5 s), row 25 (5 min) and row 35 (30 min). For contrast, the 2% and 3% tiers return 22,658,136.50 and 22,432,117.45. Any later buy, including the creator's own, pays the window rate.

**Cap on the first buy: none.** No cap appears in the docs or the ABI, and none was hit in simulation:

| First buy (row 0) | Share of supply |
| --- | --- |
| 10 HYPE | 18.98% |
| 30 HYPE | 41.27% |
| 1,000 HYPE | 95.90% |
| 20,000 HYPE | 99.79% |

The two largest were simulated from the PoolManager's address, which `eth_call` allows. A console needs its own cap.

**`firstBuyMinOut`.** The site sets it to 99% of its own estimate (docs 167; the site JS uses slippage constant `$ = 1`, i.e. 1%). On real launch `0x52f3ac13…`, minOut / out came to 0.989999. The output is deterministic: nothing can trade ahead of it, and the simulated output equalled the on-chain `firstBuy.out` exactly on 3 live pools (s08). So `minOut = simulated × 99/100` is pure insurance against the row changing.

### Evidence

- **Docs:** 149-170, 287-305, 788-878, 1378-1404, 1434-1435, 1456, 1609-1651.
- **ABI:** `docs/montra/abis.json` LaunchFactory. The error list is in [out/error_selectors.txt](evidence/launch/out/error_selectors.txt).
- **Live state:** [s01_live_state.js](evidence/launch/scripts/s01_live_state.js) → [out/s01_live_state.log](evidence/launch/out/s01_live_state.log) and [.json](evidence/launch/out/s01_live_state.json).
- **Simulations:** [s04_launchsim.js](evidence/launch/scripts/s04_launchsim.js) → [out/s04_launchsim.log](evidence/launch/out/s04_launchsim.log) and [.json](evidence/launch/out/s04_launchsim.json).
- **Zero-address cases:** [s05_factory_impl.js](evidence/launch/scripts/s05_factory_impl.js) → [out/s05_factory_impl.log](evidence/launch/out/s05_factory_impl.log).
- **Site field limits:** Montra's launch JS, downloaded read-only to `evidence/launch/downloads/js/` (`1w4sax8ues3k7.js`, `0w9y-2l5tfmzo.js`).

### Unverified

- **EIP-2612 on the quotes.** Whether any listed quote supports EIP-2612 at all. Only a junk permit was tested. Plan on approve-then-launch.
- **wNVDAx's ERC-20 route.** No live wNVDAx allowance to the factory was found, so that quote's route is inferred from MONTRA and KNTQ.

## 2. Predictability

### Answer

**Yes, every address is known before sending, and none depends on a nonce.**

- **Token:** `CREATE2(deployer = factory proxy, salt' = keccak256(abi.encode(address sender, bytes32 salt)), keccak256(initCode))`.
  - `initCode` is the EIP-1167 creation code: `0x3d602d80600a3d3981f3363d3d373d3d3d363d73 ‖ tokenMaster ‖ 5af43d82803e903d91602b57fd5bf3` (docs 1389, 1400).
  - The view `predictTokenAddress(sender, salt, configId)` returns the same address.
  - `configId` matters only through the row's module set. The same sender and salt predicted `0xd12609…` for both row 1 and row 25.
  - Another sender with the same salt gets a different, free address, so nobody can take a pending address.
- **poolId:** `keccak256(abi.encode(currency0, currency1, uint24 0x800000, int24 tickSpacing, address hook))`. The currencies are sorted, so native HYPE (`0x0`) is always `currency0`. `hook` is `getModuleSet(row.moduleSetId).hook`, and `tickSpacing` is the row's, which is 200 everywhere.
- **Splitter:** `CREATE2(factory, salt = poolId, keccak256(EIP-1167 initCode(splitterMaster)))`, which equals `predictSplitterAddress(configId, poolId)`.
- **Clone check:** the token's runtime code is the 45-byte EIP-1167 clone of `tokenMaster`. LiquidV's code matches exactly.

**LiquidV checked** (tx `0x0ec01ab6…8ab8`, block 3,723,601):
- **The launch shape.** It is not a direct factory call. It is a type-4 (EIP-7702) self-call by `0xdde7…134d` into a bundle-snipe delegate (selector `0x93535f40`). That delegate launched the token and bought for 35 wallets, using 4,450,436 gas (see also `research/liquidv-terminal/research_notes/LiquidV terminal recreation/onchain_footprint.md` lines 14-27).
- **What was decoded.** The inner `LaunchParams` used `configId` 1, salt `0x7df2d03a299f46c9ea608d78eb2b33fdd975d60fad7e4c0b0e752602c9fdd2e3` and a first buy of 1 HYPE.
- **The checks.** The creator is the delegated EOA, which is `msg.sender` to the factory.
  - The derived token `0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D` equals `predictTokenAddress` and the token in `TokenLaunched`.
  - The derived poolId `0xf8fd4b7062bba1c01d8d981e982cc80a8598a787280ce0c4ef08fee659a5217a` equals the `TokenLaunched` and `Initialize` ids.
  - `hook.poolKey(poolId)` returns the derived key.
  - Re-running `launch` with the same creator and salt reverts `FailedDeployment()`.
- **Splitter, checked on HUNG** (launch tx `0x937b0621…`, row 81): the derived splitter equals the actual `0xC3f8F7203a5d4730584d80fd41636DC8Aa5f719B` and `predictSplitterAddress`.
- **Every case in s04** returned a `(token, poolId)` equal to both derivations. Three splitters equalled `predictSplitterAddress`.

**Consequences for follow-on buys.**
- **The arguments are all known in advance.** The `LaunchRouter.swapExactIn` argument (`key`, `zeroForOne = quoteIsCurrency0`, `amountIn`, `minAmountOut`, `recipient`, `deadline`) can be fully built before the launch lands.
- **So is the output, on a row with no window.** The pool after the launch depends only on (row, supply, first buy), so a follow-on buy b after first buy a outputs exactly `firstBuyOut(a+b) − firstBuyOut(a)`. Both numbers come from simulated launches (s08). On 3 live pools whose only trade was their first buy, this matched `LaunchRouter.quoteExactIn` for a 0.1 HYPE buy to within 0, 0 and 1 wei of tokens.
- **The limits.** This holds only if nothing else trades first. On a row with a window, follow-on buys pay the window rate, so they cost far more and the formula doesn't apply.
- **Idempotency.** A same-salt retry can never create a second token. `eth_getCode(predictedToken) != 0x` is an exact "already launched" test.

### Evidence

- **Docs:** 1389, 1400, 1408-1409, 453, 459-469, 1456.
- **Scripts:** [s02_liquidv_predict.js](evidence/launch/scripts/s02_liquidv_predict.js) → [out/s02_liquidv_predict.log](evidence/launch/out/s02_liquidv_predict.log) and [.json](evidence/launch/out/s02_liquidv_predict.json); s04; [s08_followon_quote.js](evidence/launch/scripts/s08_followon_quote.js) → [out/s08_followon_quote.log](evidence/launch/out/s08_followon_quote.log).

### Unverified

- **Pre-signed follow-on buys at the RPC.** Whether the Montra RPC takes a follow-on buy that is signed and sent while the launch is still in flight.
  - The RPC runs each send before posting it (docs 2162), and a buy on a pool that doesn't exist yet reverts.
  - Docs 2214 put "a trade or a claim that would not run yet, behind one of yours still on its way" in the low-value lane (40 a minute for everyone). That suggests the same account's follow-ons are queued rather than refused.
  - Buys from other accounts before the launch lands would probably be refused.
  - None of this was tested. It is the trading/limits researcher's topic.

## 3. Metadata and logo

### Answer

There are two POSTs to `https://api.montramarkets.xyz`, with no key, no auth header and open CORS (docs 794, 1964). They weren't called here. The details below come from the docs and Montra's own launch JS.

**1. The image:** `POST /api/metadata/image`.
- **Request:** `content-type` is the file's MIME type (`image/png`, `image/jpeg`, `image/webp` or `image/gif`), and the body is the raw bytes.
- **Limits:** 2 MB at most (the site's constant is 2,097,152 bytes) and 20 an hour per connection (docs 794).
- **Site-side checks:** the file must decode as an image, be at least 64 × 64 px, and is warned about if not square, because it gets cropped to the centre.
- **Response:** `{ id, url, uri }` (the site's `uploadImage` returns `{id: s.id, url: s.url, uri: s.uri ?? s.url}`).
  - `id` is a UUID.
  - `url` is `https://api.montramarkets.xyz/metadata/<uuid>/image`, the form of a card's `imageUrl`. It served `image/jpeg` with an immutable cache header.
  - `uri` is `ipfs://bafkrei…`.

**2. The document:** `POST /api/metadata`.
- **Request:** `content-type: application/json`, with a body of `{ name, symbol, description, image: <image.uri>, website?, twitter?, telegram?, discord? }`. The site trims the fields and leaves out empty links. 30 an hour.
- **Response:** JSON whose `uri` the site reads as `metadataURI` (the shape is `ipfs://bafkrei…`).
- **What the server stores.** The server adds `external_url` (equal to `website`) and `attributes: [{trait_type:"launch_provider",value:"montra"},{trait_type:"chain",value:"elysium"}]` before storing. This was confirmed on Zinc's and LiquidV's stored documents.
- **The URI is a content hash.** It is exactly CIDv1(raw, sha2-256) of the stored bytes. Both on-chain `metaURI`s were recomputed from the fetched bytes (s07). That is why "uploading the same file again gives the same URI" (docs 794).
- **Errors** come back as non-2xx JSON `{ error }` (docs 800-803; the site's handler).

**Timing and pinning.** Upload shortly before launching: anything no launch names may be cleared after about an hour. Both files are pinned to IPFS once the launch is seen (docs 794). After a successful launch, the site POSTs both again, fire-and-forget, presumably to make sure they get pinned. The console can do the same.

**What goes on chain** (fixed forever; docs 794, 1410-1411, 844-861):

| Field | Value |
| --- | --- |
| `metadataURI` | `metadata.uri` (`ipfs://<cid>`) |
| `profile.logo` | `image.uri`, the same string as the document's `image` |
| `profile.description` | the same description |
| `profile.socials` | `{telegram, twitter, discord, website, extra: ""}`, as normalized URLs |

LiquidV, although it was launched by a bundler, used the same endpoints: `metaURI ipfs://bafkreie3bq2…`, `logo ipfs://bafkreic7rbq…`.

**Alternative:** host it yourself. Any `ipfs://` or `https://` JSON with those fields works (docs 794). Montra's site then shows the document's image.

### Evidence

- **Docs:** 792-824, 1410-1411, 1964, 1973, 2135.
- **Site JS:** `downloads/js/3kj4772gxrlw1.js` (`uploadImage`, `createMetadata`), `downloads/js/0w9y-2l5tfmzo.js` (the launch flow and image checks) and `downloads/js/1w4sax8ues3k7.js` (document builder and field limits).
- **API records:** `downloads/api_token_0x24ef…json` (Zinc) and `api_token_0xd126…json` (LiquidV).
- **Stored documents:** `downloads/ipfs_*_metadata.json` (via `ipfs.filebase.io`).
- **CID check:** [s07_cid_check.js](evidence/launch/scripts/s07_cid_check.js) → [out/s07_cid_check.log](evidence/launch/out/s07_cid_check.log).

### Unverified

- **The document response's other fields.** It is probably `{id, url, uri}` like the image's, but only `.uri` is confirmed.
- **Server-side checks:** the HTTP codes it uses for oversize or wrong-type uploads, whether it re-checks image dimensions or field lengths, and how it counts its hourly limits.

## 4. Builder code (ERC-8021)

### Answer

**Optional, and irrelevant to the launch itself.**

**The suffix format** goes after the ABI-encoded calldata: `hex(ASCII of the codes joined by ",") ‖ 1 byte, the length of that string ‖ 0x00 (schema 0) ‖ 0x80218021802180218021802180218021` (16-byte marker) (docs 1218, 1226).
- **Montra's site builds exactly this,** in function `i()` of `1w4sax8ues3k7.js`. The joined codes must be 1-255 printable ASCII bytes.
- **The site always appends `montra`:** `0x6d6f6e747261 06 00 8021…8021`.
- **In ethers v6:** `tx.data = iface.encodeFunctionData('launch', [p]) + suffix.slice(2)` (docs 1235-1240).

**It changes nothing in the launch.** The factory never reads it (docs 1218), and the RPC's carriage rules ignore it (docs 2173).
- **Simulated:** the same token and poolId, +29 bytes, and +466 gas (1,048,830 → 1,049,296).
- **Real launches:** of 57 recent direct launches, 25 carried `montra`, 1 carried `arxdrain27` and 31 carried nothing (s03). LiquidV carried none.

**A code would earn the console nothing.**
- **Codes:** `^[a-z0-9][a-z0-9-]{2,31}$`, registered by signing the programme's terms on the site. A code counts only on launches made after it was registered (docs 1214, 1243).
- **What is paid:** 25% of the protocol fee for 90 days, which is 0.1% of volume.
- **What is not paid** (docs 1251, 1269, 1317-1319): a builder's own launches; a launch whose fees pay the builder, other than a slot of its own of at most 20% in a split; trades by the creator or fee recipients; buys inside an anti-snipe window.
- **So** for a console launching its own tokens to its own fee wallets, a code earns nothing. It matters only if the console launches for third parties.

Leave it off, as instructed.

### Evidence

- **Docs:** 1216-1251, 1259-1271, 1305-1321, 2173.
- **Simulation:** s04 case `(a+sfx)`.
- **Survey:** [s03_recent_launches.js](evidence/launch/scripts/s03_recent_launches.js) → [out/s03_recent_launches.log](evidence/launch/out/s03_recent_launches.log); Montra's `launch-check` for 3 transactions is in the same log.

### Unverified

Nothing that affects the launch.

## 5. After the launch

### Answer

**The log sequence of a direct launch** (s06, 4 real launches):

```
Transfer (mint, 0x0 → hook) · Initialized (token)
[FeeSplitter.SplitterInitialized · LaunchFactory.FeeSplitterDeployed]      ← split only
LaunchHook.PoolRegistered · PoolManager.Initialize · PoolManager.ModifyLiquidity
Transfer (hook → PoolManager) · Transfer (dust burn) · LaunchHook.PoolSeeded
[LaunchHook.FeeAccrued · PoolManager.Transfer · PoolManager.Swap · Transfer (PoolManager → creator)]  ← first buy only
LaunchFactory.TokenLaunched                                               ← always the launch's last log from the factory
```

**What to read from it:**

| Need | Where |
| --- | --- |
| Token, creator, poolId | `TokenLaunched` (topic0 `0x4961817ce3ab7655aeb0a1693c07f08a5b793c56901461b33bb3753758244c6f`), emitted **by the factory address**. `token`, `creator` and `poolId` are indexed. It also carries `configId`, `quote`, `quoteIsCurrency0`, `supply`, `startTick`, `feeRecipient`, `feeLocked`, `firstBuyIn` and `firstBuyOut` (docs 1885). |
| Pool key | `PoolManager.Initialize(id, currency0, currency1, fee = 0x800000, tickSpacing, hooks, sqrtPriceX96, tick)`. Afterwards, `hook.poolKey(poolId)` or `lens.tokenView(token).key`. |
| Launch block | `receipt.blockNumber`, Elysium's block. **Not** `token.launchBlock()`, which equals the receipt's `l1BlockNumber`, HyperEVM's block. For example, 52,393,492 for block 11,636,513 (docs 1413; s06). |
| Anti-snipe window | It starts at the launch block's timestamp, the `PoolRegistered` block (docs 1148). Its end is `hook.poolConfig(poolId).earlyBuyFeeUntil`. |
| Splitter | `FeeSplitterDeployed.splitter`. It is also `TokenLaunched.feeRecipient`. |

**How to confirm success.** All of these must hold:
- `receipt.status == 1`.
- A `TokenLaunched` log from the factory address with `creator == our EOA`, `token ==` the predicted address and `poolId ==` the derived id.
- `feeRecipient` is what was expected:
  - the EOA, for the creator route;
  - X, for one address;
  - **the token itself**, for HOLDERS;
  - the predicted splitter, for a split.
- `configId` is the intended row, and `firstBuyOut ≥ minOut`.

Then cross-check: `registry.isKnownHook(key.hooks)` is true, `hook.poolKey(poolId)` matches, and `lens.tokenView(token).config.recipient` matches (all held on 4 real launches in s06).

**If the receipt doesn't come.**
- **There are no subscriptions or filters** (docs 2200), so poll `eth_getTransactionReceipt`.
- **`montra_sendStatus` was no help here.** It returned `null` for launches the console hadn't sent (s06; earlier research saw null for 40+ hashes). Treat it as a hint only.
- **The definitive test is the address.** `eth_getCode(predictedToken) != 0x` means the token exists. Also check that the account nonce has advanced.

**Reverts and what to tell an operator.** The RPC runs each send before posting it, so a revert comes back at send time with the revert bytes as its `data`, and nothing is sent (docs 2162, 2218). Selectors are from `abis.json`; every row except `LaunchesPaused` and `QuoteNotEnabled` was produced in simulation.

| Error (selector) | When | Tell the operator | Console action |
| --- | --- | --- | --- |
| `IncorrectValue()` `0xd2ade556` | The value isn't fee + first buy (HYPE row), or isn't the fee alone (ERC-20 row) | "The HYPE attached doesn't match the launch fee plus the first buy." | Re-read `launchFee()` and rebuild the value. |
| `LaunchesPaused()` `0x07b3e48e` | Montra switched launches off | "Montra has paused all launches." | Stop. Poll `launchEnabled()`. |
| `ConfigDisabled()` `0x33eeccd9` / `InvalidConfigId()` `0x0de68793` | The row is switched off or doesn't exist | "That tier/pair/anti-snipe option isn't offered now." | Reload the menu and pick an enabled row. |
| `QuoteNotEnabled(address)` `0x0cd9bd63` | The quote has been switched off | "Montra no longer allows new launches in this pair." | Pick another quote. |
| `EmptyString()` `0xecd7b0d1` | The name or symbol is empty | "Name and symbol are required." | Validate the form. |
| `SupplyOutOfRange(uint256)` `0xaa2570f9` / `SupplyNotWholeCoins(uint256)` `0x69e2ab2c` | The supply is outside 1e9-1e15 tokens, or not a whole number of tokens | "Supply must be a whole number between 1 billion and 1 quadrillion." | Validate, then multiply by 1e18. |
| `FirstBuySlippage(uint256 received, uint256 minimum)` `0xccaf07eb` | The first buy would return less than the minimum | "The first buy would get X tokens, below your minimum Y; the row's terms may have changed." | Re-simulate and recompute. It shouldn't happen with a fresh simulation. |
| `InvalidFeeRoute()` `0x7249c41a` | One recipient with a share other than 10,000; array lengths differ; `[0x0]` on an ERC-20 row | "The fee route is malformed." | Rebuild the arrays. |
| `InvalidRecipients()` `0xbabd62da` (FeeSplitter) | A split with more than 4 slots, a total other than 10,000, a 0 share, a duplicate, or zero on an ERC-20 row | "Split shares must be 2-4 distinct addresses, each above 0, totalling 100%." | Validate the split. |
| `InvalidFeeRecipient()` `0x768dc598` | A recipient is the hook, factory, PoolManager, vault, the quote (HYPE's is `0x0`), or another launch's token or splitter | "That address can't receive creator fees." | Refuse it in the form. |
| `FailedDeployment()` `0xb06ebf3d` | This sender already used this salt | "This launch already exists (or the salt was reused)." | Check `eth_getCode(predicted)`. If it has code, the launch happened: record it. Otherwise use a new salt. |
| `PermitFailed()` `0xb78cb0dd` | The EIP-2612 permit is invalid | "The quote token rejected the permit signature." | Use an approval instead. |
| The quote token's own error, e.g. `Error("ERC20: insufficient allowance")` | No or too little allowance for an ERC-20 first buy; the quote balance is too low | "Approve the factory for the first buy amount first." | Check `allowance(EOA, factory)` and the balance before launching. |
| Node error "insufficient funds for gas * price + value" (not a revert) | Balance < gasLimit × maxFee + value | "Not enough HYPE for the first buy plus gas." | Top up. |
| `WrappedError(hook, cb, reason, details)` `0x90bfb865` around a hook error, e.g. `PartialFillRejected()` `0xa1b44d46` | The hook refused the first-buy swap | "The pool refused the first buy." | Not reached even at 20,000 HYPE. Decode the layers as docs 579 describe. |
| Others in the ABI: `LaunchFeeTransferFailed`, `SafeERC20FailedOperation`, `SeedLiquidityZero`, `SeedLiquidityAboveTickCap`, `InvalidStartTick`, `TickOutOfRange`, `ReentrancyGuardReentrantCall` | Abnormal terms or failures | "Montra's contracts refused the launch (code X)." | Show the decoded name. Don't retry automatically. |

**RPC-level refusals** come back as a JSON-RPC error with `data.montra` set, and nothing is sent except on `not-posted` (docs 2218-2239). For a launch:
- `scope`: the wrong shape.
- `contract-sender`: the sender has code.
- `invalid`: a type-4 or blob transaction, over the 8 KiB size cap, a high-s signature, and similar.
- `guard`: a Safe's launch.
- `fee-low`: the fee cap is under the base fee plus 10%.
- `funds`.
- `nonce-low`, `nonce-high`, `nonce-blocked`, `nonce-pending`.
- `limit`, `budget`, `paused`, `busy`, `nodes`, `in-flight`, `barred`.
- `not-posted`: it may still land. Check the predicted address before resending.

### Evidence

- **Docs:** 457, 579, 869-877, 1148, 1404, 1413, 1860, 1885-1896, 2162, 2200, 2216-2257.
- **Receipts:** [s06_receipt_shape.js](evidence/launch/scripts/s06_receipt_shape.js) → [out/s06_receipt_shape.log](evidence/launch/out/s06_receipt_shape.log) and [.json](evidence/launch/out/s06_receipt_shape.json).
- **Reverts:** the revert matrix in s04, and [out/error_selectors.txt](evidence/launch/out/error_selectors.txt).

### Unverified

- **Two reverts weren't triggered:** `LaunchesPaused` and `QuoteNotEnabled` can't be produced read-only.
- **RPC refusal codes** are documented, not observed.

## 6. Send route

### Answer

**What the Montra RPC carries.** It carries "calls to the factory" (docs 2166): an EOA calling `factory.launch` directly as a type 0, 1 or 2 transaction. This is exactly what Montra's own site sends (`dataSuffix: "montra"`, type 2, sent to the factory; s03).

**What it refuses:**

| Shape | Refusal | Docs |
| --- | --- | --- |
| An EIP-7702 (type-4) transaction | `invalid` | 2238 |
| A sender with code | `contract-sender` | 2236 |
| A Safe's launch | `guard` | 2237 |
| A launcher, bundler or router contract of your own | `scope` | 2173 |

- **An EOA that carries a 7702 delegation** may still send an ordinary type-2 launch (docs 2236). A self-call into its delegate is refused, because it is the account's own contract.
- **LiquidV's launch, and the 3 type-4 bundles among the 60 recent launches** (selector `0x791da4a7`, 1.45-1.63M gas), could not have gone through the Montra RPC. All of them landed in sequencer blocks (s03; liquidv-terminal notes lines 60-65).

**Size and lanes.**
- **Size:** at most 8 KiB. A typical launch is 1.4-1.7 KB of calldata, so it counts as 2 sends (docs 2193). A 7,000-character description produced 8,484 bytes (and 6.06M gas), which would be refused. The site's 600-character cap keeps a launch well under the limit.
- **Lane:** launches go in the Trades lane (docs 2210). They do not use the 600-a-day "beyond trades" budget (2197).
- **Per account:** the limits are 10 a minute, 1,500 a day and 4 in flight (2194).

**Today's route.**
- **`/health`** reports `route: "direct"` and `sequencer: https://rpc.elysium.kinetiq.xyz`, with the breaker closed after 112 trips, `scope: "open"`, and sending enabled.
- **The identity call** to `0x…6d6f6e747261` answers `montra-rpc/1`.
- **Of the 60 recent launches, 59 landed in sequencer blocks** (Nitro header-nonce test). The one in an inbox block was a site-tagged split.

**Gas** (s04, `eth_estimateGas` from the funded EOA at block about 11,639,009, row 0 unless stated):

| Case | Gas | Calldata | Cost at 0.5 gwei, tip 0 | USD at $63.36/HYPE |
| --- | --- | --- | --- | --- |
| (a) creator route, no first buy | 1,048,830 | 1,540 B | 0.000524 HYPE | $0.033 |
| one recipient (bot), no first buy | 1,061,959 | 1,604 B | 0.000531 | $0.034 |
| HOLDERS only, no first buy | 1,049,615 | 1,604 B | 0.000525 | $0.033 |
| (b) 1 HYPE first buy, minOut 99% | 1,186,085 | 1,540 B | 0.000593 (+1 HYPE value) | $0.038 |
| (c) split [HOLDERS 8000, bot 2000] | 1,304,228 | 1,668 B | 0.000652 | $0.041 |
| (c2) split + 1 HYPE first buy | 1,441,490 | 1,668 B | 0.000721 (+1 HYPE value) | $0.046 |
| ERC-20 (MONTRA, row 366) 1 MONTRA first buy | 1,257,994 | 1,540 B | 0.000629 | $0.040 |

- **Matches earlier research.** "About 1.06M" agrees with the one-recipient case (1.062M) and c4's 1.059M.
- **Real launches use a little less.** `eth_createAccessList` reported 1,012,943 gas used for (a). Across 41 real no-first-buy launches, gas used was 850,535-1,124,360 (median 963,261). Across 15 with a first buy, 1,039,975-1,270,046 (median 1,145,846). One 2-way split used 1,194,555.
- **No L1 charge.** Elysium's NodeInterface `gasEstimateComponents` returned `gasEstimateForL1 = 0` and `l1BaseFeeEstimate = 0`. The cost is gas used × (base fee + tip).

**Fees today.**
- **Base fee:** 0.500-0.5007 gwei over 20 blocks, apparently a floor.
- **Tips:** `eth_maxPriorityFeePerGas` is `0x0`, and every `eth_feeHistory` reward is 0. `eth_gasPrice` reads 1 gwei.
- **Real launches:** of the 60, 47 tipped 0, 8 tipped 2 wei to 1e6 wei, and 5 were legacy type-0 transactions with no tip field. The site set `maxFeePerGas` at 1.0-2.0× the base fee and a gas limit about 1.7× gas used.
- **Set the tip yourself.** Pass `maxPriorityFeePerGas: 0` explicitly. Tips are charged in full on the sequencer path (`research/market-maker/README.md`), and ethers 6 falls back to a 1 gwei tip if `eth_maxPriorityFeePerGas` errors (`research/fee-claim/README.md`).
- **Fee cap.** Docs 2271 suggest `maxFeePerGas` = 2 × the base fee. The `fee-low` refusal fires below the base fee plus 10% (2233).
- **Balance check.** The account must hold gasLimit × maxFee + value (2234).

### Evidence

- **Docs:** 2144-2175, 2186-2239, 2255-2271.
- **Survey and receipts:** s03 (60 real launches: type, tip, fee cap, gas, suffix, inbox or sequencer) and s06 (`/health`, identity, `montra_sendStatus`).
- **Estimates:** s04 (gas, NodeInterface, fee reads).

### Unverified

- **No launch was sent,** so whether the RPC takes one, which lane it uses and how fast it lands are all as documented, not observed.
- **Whether a tip is charged** on a launch posted by the Montra RPC itself.
- **Whether the RPC refuses a 7702-delegated EOA's direct launch**, which the docs say is fine.

## 7. Simulation

### Answer

**Setup.**
- **Sender:** `0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D` (LiquidV's creator: an EOA, no code, 34.03 HYPE, nonce 52). State overrides aren't served.
- **Method:** `eth_call`, `eth_estimateGas` and `eth_createAccessList` on the Montra RPC at block about 11,639,009.
- **Parameters:** LiquidV-length strings (an `ipfs://` CID string for both URIs, a short description, twitter and website), `supply` 0, row 0.
- **Addresses:** the predicted addresses belong to this sender. The console's own EOA will get different ones.

| Case | Value | Return `(token, poolId)` | Predicted / derived | Gas |
| --- | --- | --- | --- | --- |
| (a) HYPE 1%, no first buy, salt `id("sim-a")` | 0 | `0xe662b67bEFdeDc64af01E3AFd24BaDA9d593071D`, `0x5a82b04e…ed2b24` | both match | 1,048,830 |
| (b) + 1 HYPE first buy, minOut `22655210542457567888470571` (99% of the exact `22884051052987442311586436`) | 1 HYPE | `0xC1E01148e2Acc89e7067a456BC1Ab0086D260F93`, `0x063e2387…6b65223` | both match | 1,186,085 |
| (c) split [HOLDERS 8000, `0xb0b0…0b07` 2000], no first buy | 0 | `0xe5315e51Fe570b4cFAA835A046531caF5D9811f2`, `0x47fa31dbe077e1de996db9355aca11ac44d7b63f5cb3edf9036b32cf2bebf286`; splitter `0x5Fd893c903d9094eaF72E61C72099BeEc228b64d` | token, poolId and splitter all match | 1,304,228 |
| (c2) split + 1 HYPE first buy | 1 HYPE | `0x490fbCfA25Cec281131847a19b31c74aEeb76752`; splitter `0xe8b1ca8AaeD6561D61e77E657CAFE2210f8Ce8d2` | all match | 1,441,490 |

Also simulated:
- the slot order swapped (the same gas);
- `minOut` set to the exact output (passes) and the exact output + 1 (`FirstBuySlippage`);
- the anti-snipe rows and the first-buy sizes from Q1;
- the ERC-20 first buys;
- the builder suffix;
- the full revert matrix (Q5).

**Reading the exact first-buy output.** Simulate with `firstBuyMinOut = MaxUint256`. The revert `FirstBuySlippage(received, minimum)` carries the exact output, and it held to the wei on 3 live launches (s08). This is the clean way to quote a first buy before any pool exists. `LaunchLens.seedPreview(factory, row, supply)` gives the opening seed: row 0 opens at tick 169,800, liquidity 205,600,513,195,795,932,137,885, at about 42.27 HYPE market cap (about $2.7k).

**Reuse of the earlier simulators.** `c4_launchsim.js`'s parameter shape was reused. `c5_splitsim.js` simulates splitter `collect` and `rotate` on HUNG rather than a launch, so only its approach carried over.

### Evidence

s04 ([script](evidence/launch/scripts/s04_launchsim.js), [log](evidence/launch/out/s04_launchsim.log), [json](evidence/launch/out/s04_launchsim.json)) and s08. The helpers in [scripts/lib.js](evidence/launch/scripts/lib.js) are adapted from `mylib.js`, with the same read-only guard and `sendL2Message` added to it.

### Unverified

Simulations run against current state at `latest`. A real launch lands a few seconds later; for the launch itself only the address uniqueness check depends on that.

---

## Implementation notes for the console

### Calldata recipe

```
to       = registry.get("factory")                       // 0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15 today
data     = 0x579ba2d5 ‖ abi.encode(LaunchParams)          // ethers: new Interface(LaunchFactory.json).encodeFunctionData("launch", [p])
           [‖ ERC-8021 suffix, only if approved]          // hex(code) ‖ len ‖ 00 ‖ 80218021802180218021802180218021
value    = launchFee + firstBuyAmount   (row.quote == 0x0)
         = launchFee                    (ERC-20 row; first buy via allowance or permit)
type 2, chainId 99901, nonce = pending nonce,
maxPriorityFeePerGas = 0 (explicit), maxFeePerGas = 2 × latest baseFeePerGas,
gasLimit = eth_estimateGas × 1.3 (the site uses about 1.7×; only gas used is charged)

p = { name, symbol, metadataURI: metadata.uri,
      profile: { logo: image.uri, description, socials: { telegram, twitter, discord, website, extra: "" } },
      configId: <enabled row id>, supply: 0n | wholeTokens*1e18, salt: <32 random bytes, persisted>,
      feeRecipients: [] | [X] | [0x…01] | [a,b(,c,d)], feeShares: [] | [10000] | [10000] | [...sum 10000],
      firstBuyAmount, firstBuyMinOut: exactOut*99/100 (0 when no first buy),
      permit: { deadline: 0, v: 0, r: 0x0…0, s: 0x0…0 } }
```

### Order of steps

1. **Read the live state.** None of these may be cached across launches:
   - Registry: `get("factory")`, `get("lens")`, `get("router")`, `get("quoteRegistry")`, `hooks()`.
   - Factory: `launchEnabled()`, `launchFee()`, `configCount()`.
   - The chosen row: `getConfig(row)`, which must be `enabled` and have the intended quote, `totalFeePips` and `earlyBuyFee*`. Then `getModuleSet(row.moduleSetId)` for the hook, token master and splitter master.
   - `QuoteRegistry.isEnabled(quote)`.
   - The Montra RPC's `/health`: `sends.enabled` and `sends.reason == null`.
   - The latest block's `baseFeePerGas`.
2. **Check the sender.** `eth_getCode(EOA) == 0x`, or at most a 7702 delegation; never send type 4. Read the balance and the pending nonce.
3. **Validate the inputs with the site's limits:**
   - name 48 characters at most, symbol 16;
   - description 600 characters and 1,200 bytes at most;
   - each link 256 characters and 512 bytes at most;
   - the image 2 MB at most, PNG, JPEG, WebP or GIF, at least 64 × 64 px;
   - supply a whole number between 1e9 and 1e15;
   - the fee route: 2-4 distinct slots summing to 10,000, each above 0, none of them a system contract, `0x…dEaD` or a known contract;
   - a **console-side cap on `firstBuyAmount`**, because the contract has none: 1,000 HYPE buys 95.9% of supply.
4. **Upload the metadata,** within about an hour of the launch: `POST /api/metadata/image` → `image.uri`, then `POST /api/metadata` with `{name, symbol, description, image: image.uri, links…}` → `metadata.uri`. Mind the limits: 20 images and 30 documents an hour per IP.
5. **Generate and persist the salt** (32 random bytes) with the job, before signing. Then predict:
   - the token: `predictTokenAddress(EOA, salt, row)`, checked against the local CREATE2 derivation;
   - the poolId;
   - the splitter, if any: `predictSplitterAddress(row, poolId)`.

   Assert that `eth_getCode(token) == 0x`.
6. **Quote the first buy,** if there is one: simulate with `firstBuyMinOut = MaxUint256` and parse `FirstBuySlippage(received, …)`. Set `minOut = received × 99 / 100`.
   - **ERC-20 row:** if `allowance(EOA, factory) < firstBuyAmount`, send `approve(factory, firstBuyAmount)` first (it goes in the RPC's approvals lane, docs 2212) and wait for its receipt.
   - **Follow-on buys** on a row with no window: compute their exact outputs as `firstBuyOut(a+b) − firstBuyOut(a)`.
7. **Simulate the launch.** `eth_call` the launch from the EOA with the exact value and check that the return equals the predicted `(token, poolId)`. Then `eth_estimateGas`.
8. **Sign and send, only with explicit approval.** Sign the type-2 transaction locally and send it with `eth_sendRawTransaction` to `https://rpc.montramarkets.xyz`. Handle the `data.montra` refusals (Q5). On `not-posted`, or any doubt, check `eth_getCode(predictedToken)` and the nonce before resending. Resend with the **same nonce and salt**: a duplicate can only revert `FailedDeployment`, never make a second token.
9. **Confirm.** Poll `eth_getTransactionReceipt`, then verify the `TokenLaunched` fields and the cross-checks in Q5. Record:
   - the token, poolId and pool key (from `Initialize`);
   - the Elysium block and its timestamp (the anti-snipe start);
   - `firstBuyIn`, `firstBuyOut` and the splitter.

   Optionally re-POST both metadata files, as the site does.

### Values to read live, never hard-code

- **Addresses:** the factory, hook, lens, router and quote registry, from the registry. Not the defaults from `artificialneko-api`.
- **Factory state:** `launchFee`, `launchEnabled`.
- **The row:** the whole row (`getConfig`) and its module set. The row ids for the anti-snipe options differ per quote.
- **The quote:** that it is enabled, and its decimals.
- **Fees:** the base fee.
- **The sender:** its nonce, balance and code.
- **The RPC:** its `/health`.
- **The first buy:** its exact output, by simulation.

### Pitfalls

- **Wrong `value`** reverts `IncorrectValue`. HYPE rows need fee + buy exactly. ERC-20 rows need the fee only, with zero extra.
- **The tier and the anti-snipe window come from the row.** Choosing "2% with a 5-minute window" means finding that row; no separate field sets either. The window starts at the launch block's time, and only the launch's own first buy is exempt. The console's own follow-on buys, and any pre-signed snipes, pay up to 99%.
- **Fee routes that silently lose money:** `0x…dEaD`, a contract with no claim logic, or a typo. These are accepted. A split, or HOLDERS, locks the fee for good (`feeLocked`).
- **`launchBlock()` on the token is HyperEVM's block number.** Use the receipt's `blockNumber`, and index from it.
- **Use an EOA only.** No type-4 transactions, no Safe and no launcher contract through the Montra RPC. Bundled launch-plus-snipe transactions in the LiquidV style need the sequencer directly, outside the Montra RPC.
- **The 8 KiB transaction cap.** Long strings also cost gas: about 6M gas at 7 KB.
- **Tips.** Set `maxPriorityFeePerGas: 0` explicitly. Without it, the ethers 6 fallback tips 1 gwei, about 3× the cost.
- **Salt handling.** Never regenerate the salt on a retry unless the first attempt definitely didn't land. Persist it before signing.
- **Simulation needs a funded `from`.** Too little balance comes back as a node error ("insufficient funds"), not a revert, and state overrides aren't available.
- **There is no on-chain deadline on a launch,** and speeding up or cancelling does nothing through the inbox (docs 2182). A launch that is late keeps its first-buy price but moves the anti-snipe window.
- **Treat stored strings as untrusted when displaying them.** Render only `http(s)://` and `ipfs://` links (docs 1410), and read `ipfs://` through `ipfs.filebase.io` (docs 1411).
