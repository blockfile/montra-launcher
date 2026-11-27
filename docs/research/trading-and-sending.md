# Trading, funding and sending for montra-launcher

Checked 2026-11-27 (about 14:55-15:35 UTC), read-only: only `eth_call`, `eth_estimateGas`, `eth_createAccessList`, `eth_getLogs` and other reads. Nothing was signed or sent. Scope: how a backend console holding 1 dev wallet and 10-25 of the operator's own wallets on Elysium (chain 99901) funds them, buys and sells a Montra token from them, and sweeps them back, within what the Montra RPC carries. The launch call itself and the old pons-launcher codebase are covered by the other two researchers. Funding is only by direct, visible transfers from the operator's own wallet.

"Docs N" means line N of `docs/montra/llms-full.txt`. A fresh download at 15:00 UTC (`evidence/trading/downloads/llms-full-2026-11-27T15.txt`) is identical to the snapshot, and so is `abis.json` (same SHA-256). Script outputs are in `evidence/trading/out/`. Gas is costed at the measured base fee of 0.5 gwei and HYPE at $66.07 (the API config's price).

## Bottom line

Everything the console needs is within what the Montra RPC carries, at a fraction of a cent per transaction. What limits it is the send rate. Trade only through `LaunchRouter.swapExactIn`. A buy pays HYPE as exactly `value = amountIn`. A sell needs a one-time plain ERC-20 `approve` of the token to LaunchRouter (not Permit2; the token has no `permit`), and it can pay its proceeds straight to the dev wallet. `quoteExactIn` at a block matches the swap at that block to the wei. For a burst of the console's own buys, price buy k as quote(cumulative k) − quote(cumulative k−1): on real back-to-back buys this was within 1 wei, while quoting each buy alone overstated the second buy by 3.8-5.6%. Funding and sweeping take one plain HYPE transfer per wallet (21,000 gas, no L1 fee, about $0.0007), and nothing batches through the RPC. From one IP the console gets 20 sends a minute, and the dev wallet 10. So funding 25 wallets takes at least 2-2.5 minutes, a 25-wallet buy or sell at least 60-75 s, and 25 sell approvals at least 2-2.5 minutes. A full fund → buy → approve → sell → sweep cycle is about 125 sends, about 9.6M gas (about $0.32) and about 10 minutes. Through the Montra RPC the console's buys cannot land in the launch block: the RPC runs every send first and refuses a buy into a pool that does not exist yet. On 425 real launches, a buy by anyone other than the creator landed in the launch block once and at L+1 on 51 launches, always from one of 9 sniper bots, so the console should plan its burst over a minute or more. A buy inside an anti-snipe window at the launch second receives about 1% of the tokens it would get after the window. `montra_sendStatus` answered null even for fresh sends, so reconcile with receipts and nonces. Set `maxPriorityFeePerGas: 0` and `maxFeePerGas ≈ 2 × base fee` explicitly. Some public sequencer path is clearly accepting other people's contract creations and EIP-7702 transactions today, but whether Alchemy or the Conduit node takes ours is still untested.

---

## 1. Buying and selling

### Answer

**LaunchRouter** is `registry.get("router")`, today `0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157`. Read it from the registry `0xF1E2…2aa7` at start-up.

```
swapExactIn(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key,
             bool zeroForOne, uint128 amountIn, uint128 minAmountOut, address recipient, uint256 deadline) s)
  payable returns (uint256 amountOut)                       // selector 0x9bfaf204
quoteExactIn((PoolKey) key, bool zeroForOne, uint128 amountIn) nonpayable returns (uint256)   // 0x9efe7d00
event Swapped(bytes32 indexed poolId, address indexed sender, address indexed recipient, bool zeroForOne, uint256 amountIn, uint256 amountOut)
errors: Expired(uint256), IncorrectValue(), InvalidRecipient(), ZeroAddress(), TooLittleReceived(uint256 amountOut, uint256 minAmountOut),
        RefundFailed(), SafeERC20FailedOperation(address), UnexpectedRevert(bytes) (quote only), ReentrancyGuardReentrantCall(), NotPoolManager()
```

- **Pool key.** Take it from `hook.poolKey(poolId)` or `LaunchLens.tokenView(token).key`, and check `registry.isKnownHook(key.hooks)` (docs 451, 547-562). Every published row is `fee = 0x800000`, `tickSpacing = 200` and hook `0x6b12…F8EC` (docs 459-468). The key can be built offline from the token and quote addresses: `keccak256(abi.encode(c0, c1, 0x800000, 200, hook))` equalled the `TokenLaunched` poolId on 40 of 40 launches (`out/t6_poolid_check.txt`).
- **Buy, HYPE quote.** `zeroForOne = true`: HYPE is address 0, so it is always currency0 (`config.quoteIsCurrency0`). Set `amountIn` to the HYPE in wei and **`value = amountIn` exactly**; 1 wei more or less reverts `IncorrectValue()`. Set `minAmountOut = predicted × (1 − slippage)` and `recipient` = the wallet (anything but the router or zero). `deadline` = the latest block's timestamp + N. It is inclusive: a deadline equal to the block's time passes (docs 601-619).
- **Sell, token → HYPE.** `zeroForOne = false` on a HYPE pool (in general `!quoteIsCurrency0`). `value = 0` (1 wei reverts `IncorrectValue`). It needs a **plain ERC-20 `token.approve(LaunchRouter, amount or max)`**, sent once per wallet per token. **The spender is LaunchRouter.** It is not Permit2, and `LaunchToken` has no `permit()` (ABI), so the approval is its own transaction. The router pulls the tokens with `transferFrom` (`SafeERC20FailedOperation` is in its ABI) and pays native HYPE to `recipient`.
- **Buy with an ERC-20 quote** (MONTRA, KNTQ, wNVDAx, …). First `quote.approve(LaunchRouter)`, then `zeroForOne = quoteIsCurrency0` and `value = 0`. The side differs by quote. MONTRA (`0x063f…`) was currency0 on 24 of 24 launches, KNTQ (`0xe45a…`) was currency1 on 15 of 17, so always read `quoteIsCurrency0`. A sell on such a pool pays out the quote ERC-20, not HYPE.
- **Minimum and deadline.** The minimum output is the only price protection, and the deadline is the only cancel (docs 904, 2182). Set no price limit (LaunchRouter has none), since a swap that fills only part of its amount reverts (`PartialFillRejected`, docs 904).
- **When to use the Universal Router** (`registry.get("universalRouter")` = `0xA13f…4b45`). Only for exact-output trades, multi-hop routes (for example HYPE → plain HYPE/wNVDAx pool → a wNVDAx-quoted launch in one transaction, docs 742-761), or if LaunchRouter were ever withdrawn. It costs more in every way:
  - It counts as 2 sends (calldata 1,284 B, over 1 KiB, docs 2193) and uses 145-221k gas.
  - Every ERC-20 input needs two approvals: `token.approve(Permit2)` in the Approvals lane, then `Permit2.approve(token, UR, amount, expiry)` in the Low-value lane. Permit2's allowance expires and must be renewed (docs 677-700, 2169, 2212, 2214).
  - The deployed build needs `minHopPriceX36` in the swap structs (docs 636-639). The old struct passes on native-quoted pools and reverts with no data where currency0 is an ERC-20, so a test on a HYPE pool proves nothing.
  - A native exact-output trade must add `SWEEP`, or the surplus stays in the router (docs 765).
  - The RPC carries it only within at most 6 commands, 8 actions and 4 hops, naming only HYPE, listed quotes and Montra tokens (docs 2168).

  For this console, use LaunchRouter for every trade.
- **Selling 100% of the balance.** There is no "whole balance" value in LaunchRouter. `amountIn = 0` reverts `SwapAmountCannotBeZero`, and balance + 1 reverts `ERC20InsufficientBalance`. Read `token.balanceOf(wallet)` at the latest block, quote exactly that amount, and send it as `amountIn`. A launch token's balance never changes on its own: there is no rebase and no transfer tax, and holder rewards are paid in the quote, not the token (docs 180-191). An incoming transfer can only leave dust behind. A holder's whole balance always sells: a sale reverts `PartialFillRejected` only if it names more tokens than have ever left the pool (market-maker findings C6, line 314).
- **Sweeping proceeds inside the sell.** `recipient` may be the dev wallet. The HYPE then goes straight there in the trade itself, which counts as a trade, not a non-trade send.

### Evidence

All at pinned block 11,639,844 (`out/t2_trade.json`, `out/t2b_allowance_antisnipe.json`, scripts `t2_trade.js`, `t2b_allowance_antisnipe.js`):

| Case | Result |
| --- | --- |
| Sell of a real seller's whole balance (273,890.2 tokens of `0xb56c…0a41`, EOA `0x92e4…e7a0`) | `quoteExactIn` = 0.522420728757544017 HYPE; `swapExactIn` with min = quote returns exactly that; min = quote+1 → `TooLittleReceived(522420728757544017, …018)`. Gas 139,558; 141,864 with recipient `0x…beef` (the access list shows `0x…beef` touched). |
| That seller's allowances | Max `allowance(seller, LaunchRouter)`; `Permit2.allowance(seller, token, LaunchRouter)` = 0; `allowance(seller, Permit2)` = 0 |
| Two holders with no LaunchRouter allowance, selling their balance | `ERC20InsufficientAllowance(0xc6E9a8E1…3A157, 0, balance)`: the spender named is LaunchRouter |
| `approve(LaunchRouter, max)` | 49,422 gas, 68 bytes of calldata |
| Sell with value 1 wei / amount balance+1 / amount 0 / deadline ts−1 / deadline = ts | `IncorrectValue` / `ERC20InsufficientBalance` / `SwapAmountCannotBeZero` / `Expired(ts−1)` / ok |
| Buy of 0.001 HYPE on the same pool | Quote 502.573564726825454369 tokens = swap output; min+1 → `TooLittleReceived`; value ±1 wei → `IncorrectValue`; gas 134,571 |
| Buy with KNTQ as quote (pool `0x51aa…cd93`, KNTQ = currency1) | `zeroForOne = false`, value 0: output = quote; value 1 wei → `IncorrectValue`; gas 233,266; no allowance → `Error("ERC20: insufficient allowance")` (KNTQ's own revert string) |
| Real early LaunchRouter buys (38) | 149,756-224,210 gas (`out/t1d_details.json`) |

Earlier checks agree. Market-maker findings C1-C2 (lines 262-276) confirm the selectors, and the V4Quoter matched LaunchRouter on 24 of 24 quotes. A Universal Router `V4_SWAP` + `SWEEP` buy delivered exactly LaunchRouter's quote at 144,772 gas with 1,284 B of calldata, and the UR bytecode holds `InvalidHopPriceLength`. Fee-claim C7 (lines 1007-1019) shows a buy to `0x…dEaD` as recipient works.

### Unverified

- That the RPC carries a sell with `recipient` ≠ sender, or approvals. This is doc-stated only (docs 2166-2167, 2212); nothing was sent.
- The live `/health` now shows undocumented flags: `"plainSwaps": true, "siteRoutes": true, "saffron": true, "v3": null` (`out/t0_probe.json`). `plainSwaps` may mean the RPC now carries swaps through plain, hookless pools, such as wNVDAx → HYPE. This is untested and not in the docs.

## 2. Quoting

### Answer

- **The recipe.** `eth_call` LaunchRouter `quoteExactIn(key, zeroForOne, amountIn)` at `"latest"`, or at a pinned block number for reproducible checks. It is not a view, so use `eth_call` or viem's `simulateContract` (docs 564-575). It returns the output after every fee and after the price moves. A refusal comes back as `UnexpectedRevert(bytes reason)` (`0xc47bc67c`) wrapping the pool's error, or a hook error wrapped in `WrappedError` (docs 577-599). Before a pool exists it returns `UnexpectedRevert(PoolNotInitialized())`.
- **Does it match execution?** Yes, exactly, against the same pool state. Today, at one block, the buy and full-balance sell outputs equalled their quotes to the wei, and min = quote + 1 reverted with the exact amount (table above). Docs 245, 421, 566 and 912 say the same, and earlier research found 24 of 24 matches. It does not hold across blocks: other trades move the price, and inside an anti-snipe window the rate changes every second.
- **Bursts of the console's own buys.** At one block, price buy k as `quoteExactIn(S_k) − quoteExactIn(S_{k−1})`, where S_k is the cumulative input of buys 1..k in the order they will land. On two real runs of consecutive LaunchRouter buys with no other swap between them, this predicted each buy's `amountOut` to within 1 wei. Quoting each buy alone at the same block overstated the second buy by 3.78% and 5.61% (`out/t2c_sequence.json`). So set the k-th wallet's minimum from the cumulative difference, never from a single quote.
- **Slippage.** The Montra RPC runs every send once before taking it and refuses one that would revert now, with nothing sent and nothing paid (docs 2162). A tight minimum therefore mostly costs a re-sign, not gas, on this path. On chain, a missed minimum costs about 132k gas ($0.0044) and an expired deadline about 24k ($0.0008) (bisected today: 132,388 and 23,684; `out/t2_trade.json`).
  - Use 1% on calm pools (docs 613, 1106).
  - Use 3-5% in a new token's first minutes, when snipers land at L+1 (section 3) and small pools move 2-10% a minute at p90 (market-maker findings C20, lines 428-434).
  - Keep deadlines short: latest block time + 10-30 s.
- **The live buy fee inside an anti-snipe window.** Two pairs of readers exist, and they differ inside a window:
  - **A buy's rate now:** `token.buyTaxRate()` (bps, rounded up), `hook.currentBuyFeeRate(poolId)` (pips) and `LaunchLens.poolView(hook, poolId).buyFee`, with `buyEffectiveTotalFee` the all-in figure a buy should be priced from.
  - **A sale's rate, and a buy's outside any window:** `token.sellTaxRate()` and `taxBps()` (the pool's total fee), and `LaunchLens.feeBreakdown(hook, poolId).total`.

  Never price a buy from `taxBps`, which under-reports it inside a window (docs 962, 1017-1019, 1078-1082, 1412). Read on the chain's clock, not the wall clock (docs 1022), with `LaunchLens.buyFeeSchedule(hook, poolId)` giving `(startPips, endPips, startsAt, endsAt, nowPips)` in one read (docs 1020, 1436). `quoteExactIn` already includes the rate of the block it runs at (docs 1088, 1130).

### Evidence

A real 30-second window on a 3% HYPE pool (`0xcfdc…f497`, launched at block 11,615,665), read at historical blocks (`out/t2b_allowance_antisnipe.json`):

| After launch | `buyTaxRate` (bps) | `sellTaxRate` = `taxBps` | `currentBuyFeeRate` = schedule `nowPips` | `feeBreakdown.total` | Tokens for 0.01 HYPE |
| --- | --- | --- | --- | --- | --- |
| 0 s (L+1) | 9,900 | 300 | 990,000 | 30,000 | 2,366 |
| 3 s | 8,940 | 300 | 894,000 | 30,000 | 25,075 |
| 9 s | 7,020 | 300 | 702,000 | 30,000 | 70,492 |
| 21 s | 3,180 | 300 | 318,000 | 30,000 | 161,312 |
| 34 s and later | 300 | 300 | 30,000 | 30,000 | 229,416 |

Every row matches the formula B = S − ⌊(S − T)·(t − t₀)/W⌋ (docs 1008, 1434). A MONTRA-quoted 1% pool with a 30 s window showed the same pattern (9,900 → 100 bps).

### Unverified

- The cumulative-difference rule was checked on 2 runs (4 buys) only. It follows from the fee being a fixed share of each exact-input buy, but past the LP line, or when crossing graduation inside the burst, it was not tested.

## 3. Buys right after a launch

### Answer

- **Block time and clock.**
  - Kinetiq documents 100 ms canonical blocks (`liquidv-terminal/evidence/feasibility/downloads/kinetiq-blocks-fees-and-ordering.txt`).
  - Measured: 7.9 blocks/s (about 127 ms) across the 425-launch scan, and 9.1/s over 2,000 blocks at 15:00 UTC (`out/t1d_details.json`, `out/t0_probe.json`).
  - Block timestamps are whole seconds. 51 of 55 buys at L+1 carried the launch's own second.
- **Ordering by tip.** Kinetiq says transactions are "ordered by priority fee within each block, with no privileged lanes". Montra says ordering "is the sequencer's to set and may change" (docs 1769).
  - Measured over 600 sequencer blocks: in 87.7% of 4,514 pairs with different tips, the higher tip came first. 330 of 546 blocks with 2 or more transactions were fully sorted by tip (`out/t7_ordering.json`).
  - So ordering is mostly, not strictly, by tip.
- **Tips are charged in full.** 60 of 60 sampled sequencer transactions paid exactly their tip, as did 65 of 65 early buys (`out/t7_ordering.json`, `out/t1d_details.json`). Earlier research found 210 of 210.
  - Legacy (type-0) launches sent at a 1 gwei `gasPrice` paid a 0.50 gwei tip, i.e. 2 × base (`out/t1c_summary.json` `detailLaunchTips`).
  - Docs 2271 ("only the base fee is charged") is out of date.
- **Can the console's buys land in L or L+1?**
  - **Through the Montra RPC, not in L.** The RPC runs each send against its node's latest state and refuses one that reverts (docs 2162, 2218). Until the launch is in a block the RPC's node has, a buy into that pool reverts `PoolNotInitialized`. It is refused with nothing sent, costing no gas and leaving the nonce unused, but it counts against the 60 attempts a minute per connection (docs 2195).
  - **L+1 through the Montra RPC is unknown.** It needs the RPC's node to see block L and forward the buy within about one block (about 110-130 ms).
  - **Realistic expectation (inferred, not measured).** The console sees the launch receipt about 1 s after its block (visibility lag 0.24-1.7 s, market-maker C12, lines 362-368), then sends, so its first buy should land a few blocks to a few seconds after L. The 20-a-minute connection limit (section 4) then spreads 25 buys over 60 s or more.
  - **On a direct sequencer path (untested for us)**, a buy can share the launch's block only if it arrives in the same tick with a lower tip than the launch. Observed once: the launch at index 1 tipped 4.998 gwei, and a LaunchRouter buy at index 2 tipped 4.975 gwei (gas limit 900k) (`out/t1d_details.json`, `launchBlockDetail`).
  - A buy that reaches the sequencer before the launch, or outranks it on tip, runs first and reverts. Since ordering is not strict, even a lower tip is not a guarantee.
- **Can buys be signed before the pool exists?** Yes. Every field is knowable in advance:
  - The token address comes from `factory.predictTokenAddress(sender, salt, configId)` (docs 1400), and the key from it (verified offline, section 1).
  - Each fresh wallet's nonce is 0; receiving HYPE does not raise it.
  - Use a fixed gas limit, for example 300,000. Real early buys used 144,907-397,490 gas (p50 150,701) under fixed limits of 400k-10.5M.
  - Fees: `maxFeePerGas` ≈ 2 × base and tip 0. The RPC's `funds` check needs balance ≥ value + gasLimit × maxFee (docs 2162, 2234).
  - The weak point is `minAmountOut`, which has to assume the state after the launch. Through the Montra RPC a stale minimum is simply refused, so re-sign at the same nonce.
  - Pre-signing only saves milliseconds on the Montra RPC, because the buy still cannot be sent before the launch lands.
- **A buy sent to a pool that does not exist yet** reverts `PoolNotInitialized()` (`0x486aa307`), raised by the PoolManager and passed through by `swapExactIn` unwrapped.
  - The revert burns 35,558 gas (bisected), about 0.0000178 HYPE or $0.0012. The value is returned and the nonce is consumed.
  - The quote returns `UnexpectedRevert(0x486aa307)` (`out/t2_trade.json`, `noPool`).
  - In practice nobody pre-fires: across blocks L−2..L+3 of 30 sniped launches, 47 transactions referenced the new token and none reverted (`out/t1e_failed.json`). Snipers react to the launch block.
- **What an anti-snipe window does.** Every buy outside the launch transaction pays the falling rate, including buys from the operator's own other wallets. Only the creator's first buy inside the launch transaction is exempt (docs 305, 971, 1435). In the launch second a buy pays 99% and gets about 1% of the tokens (2,366 against 229,416 in the table in section 2).
  - The premium goes to the creator side (docs 307, 971, 1149). If the dev wallet is the fee recipient, it comes back to the dev's claimable balance less Montra's 0.4% of the leg (market-maker findings C10, line 348). The wallets end up with about a hundredth of the tokens, and the volume prints up to 100 times larger (docs 965, 1083).
  - **Plan the buys for `block.timestamp ≥ earlyBuyFeeUntil`, or launch with no window.** Bots already do this: on all 4 window launches that drew buyers, the first buy landed in exactly the window's end second (`out/t1f_antisnipe_timing.json`).

### Evidence: 425 real launches (blocks 11,610,850-11,637,680, about 57 minutes)

From `out/t1b_aggregate_raw.json` and `out/t1c_summary.json`. A buy counts as "non-creator" when it is in a separate transaction whose sender is not the `TokenLaunched` creator.

| | Launch block L | L+1 | L+2 |
| --- | --- | --- | --- |
| Launches with ≥1 non-creator buy | 1 | 51 | 9 |
| Non-creator buy transactions | 1 | 55 | 9 |
| Distinct senders | 1 | 9 | 4 |
| …through LaunchRouter | 1 | 30 | 7 |
| Creator's own buys in a separate tx | 0 | 0 | 0 |

- **Who bought.** Only 72 of 425 launches drew any non-creator buy in their first 70 blocks (about 9 s). For 50 of those 72, the first came at L+1. Most launches are spam: 277 had no first buy.
- **The senders** are a handful of bots with fixed gas limits (`out/t1d_details.json`):

  | Bot | Launches hit | Route | Tip | Gas limit |
  | --- | --- | --- | --- | --- |
  | `0xfacad26e…` | 18 | `0x1b341fdd…` | 60.6-158.7 gwei | 750k (buys of 1-2 HYPE) |
  | `0xbd5f9b07…` | 18 | LaunchRouter | 0 | 450k, always 0.818 HYPE |
  | `0x642716c5…` | 10 | LaunchRouter, legacy type 0 | 1.5 gwei | 400k (0.10-0.15 HYPE) |
  | `0x3cca3667…` | 7 | LaunchRouter, legacy type 0 | 6 gwei | 10.5M (0.01 HYPE) |

  A zero-tip LaunchRouter buy landing at L+1 is consistent with the Montra RPC being fast enough, but chain data cannot show which endpoint any bot used.
- **The 20-launch detailed sample** (full blocks L−1..L+2 with receipts, `out/t1_launches_raw.json`): 17 of 20 drew no swap in 70 blocks. The other 3 drew buys at L+1 and L+2, none in L. One launch was an EIP-7702 self-call bundling 3 swaps.
- **Window launches.** 27 of the 425 launches had an anti-snipe window: 23 of 5 s, 2 of 10 s, 2 of 30 s. 23 of them drew no non-creator buy in 70 blocks. In all 4 that did, the first buy landed at exactly `endsAt`. `startsAt` equalled the launch block's time.

### Unverified

- The console's own landing delay through the Montra RPC after a launch. It needs a real send.
- Whether L+1 is reachable through the RPC.
- Same-block ordering of a direct-path buy relative to a launch.

## 4. Send rules and limits for a multi-wallet console

### Answer

**Limits** (docs 2186-2214). An account is a wallet. A connection is an IPv4 address or an IPv6 /64.

| | Per account | Per connection | Notes |
| --- | --- | --- | --- |
| Sends | 10/min, 1,500/day, 4 on their way at once | 20/min, 6,000/day | plus 60 attempts/min per connection, refused or not (docs 2195) |
| Non-trade share of the day (anything but a trade, a launch or money leaving) | 600/day | 2,000/day | IPv6 /48 10,000; IPv4 /24 20,000 (docs 2197) |
| Approvals lane | 5/min | 10/min | 120/min for everyone; IPv4 /24 40 (docs 2212) |
| Money-leaving lane (withdrawals ≥ 0.001 HYPE, real claims) | 3/min | 6/min | 60/min for everyone (docs 2211) |
| Barred | 1 h after 3 drops of its own doing in an hour | 1 h after 9 | (docs 2228) |
| Size | — | — | each KiB past 1 KiB counts one more send: LaunchRouter swap or approval 1, UR trade or launch 2, the longest launch 6 (docs 2193) |

There are also lanes shared by all users, each a minute: Trades 200, Money leaving 60, Approvals 120, Montra's other calls 60, **Low-value 40**. Low-value holds plain HYPE transfers, token transfers, Permit2's own `approve`, trades under 0.001 HYPE, and any trade or claim sitting behind one of the account's own still on its way (docs 2206-2214).

**What is carried and what is refused** (docs 2164-2173, 2236-2239):

| Transaction | Carried? | Lane / counting |
| --- | --- | --- |
| `LaunchRouter.swapExactIn` on a pool whose key names a Montra hook | yes (2167) | Trades; 1 send |
| Universal Router `execute` that really trades a Montra pool | yes, with conditions (2168) | Trades; 2 sends |
| Plain HYPE transfer, no calldata | yes, ≤ 100,000 gas to any address; more only to a no-code address or a Montra contract (2171) | Low-value; non-trade |
| ERC-20 calls on Montra tokens and listed quotes (`transfer`, `approve`) | yes, doc-stated (2166) | `transfer`: Low-value ("a token's own moves", 2214), non-trade. `approve` to router / Permit2 / factory: Approvals (2212), non-trade |
| `Permit2.approve` for the Universal Router | yes (2169) | Low-value |
| Hook `claim`, splitter, token `distribute` / `claimRewards` | yes (2166) | Money leaving (real claim) or Montra's other calls (2211, 2213) |
| `ArbSys.withdrawEth(destination)` | yes (2170) | Money leaving if ≥ 0.001 HYPE, else Low-value |
| Contract creation, your own router or launcher, disperser, Multicall3, PositionManager, fee-market fills | **refused** `scope` (2173). Kinetiq lists a standard `Disperse` deployment on Elysium; it is still not a Montra contract | — |
| EIP-7702 (type-4), blob, malformed, high-s, a second send in one batch | **refused** `invalid` (2238) | — |
| A sender with code (Safe, smart account) | **refused** `contract-sender`; an EOA under an EIP-7702 delegation is fine as a sender (2236) | — |

**What a refusal looks like** (docs 2202, 2218-2253). Refused sends answer HTTP 200 with a JSON-RPC error whose `data.montra` names the reason, beside words for a wallet to show, which may change. Only `not-posted` means something may have been sent.

```
{"error":{"code":-32003,"message":"…","data":{"montra":"scope"}}}                       // never taken, however often sent
{"error":{"code":-32005,"message":"…","data":{"montra":"limit","scope":"sender-minute","retryAfter":12}}}
{"error":{"code":-32000,"message":"…","data":{"montra":"nonce-high","next":…}}}          // also nonce-low, nonce-blocked (+ the dropped hash), nonce-pending
{"error":{"code":-32000,"message":"…","data":{"montra":"fee-low","need":…}}}             // fee cap under base fee + 10%
{"error":{"message":"…","data":"0x486aa307"}}                                            // reverted in the RPC's own run: no code, data = the revert's bytes
```

`data.montra: "scope"` (a transaction the RPC doesn't carry) is a different thing from `data.scope` (whose limit was met: `sender-minute`, `client-minute`, `sender-nontrade-day`, `all-low-minute`, …; docs 2241-2253). Read limits answer HTTP 429 with a `retry-after` header and `-32005` `{montra:"limit", scope:"client", retryAfter}`. Earlier runs observed retryAfter of 3-45 s (market-maker C17, lines 1095-1103). The exact JSON of send refusals is doc-stated; none was observed, because nothing was sent.

**`montra_sendStatus`** (docs 2257) should answer `queued`, `posted` (with `l1Hash`, `messageIndex`), `landed`, `dropped` or `failed`, the last two with a `code`. It returned **null for 16 of 16 hashes today**, including zero-tip launches only 30-60 s old that probably came from Montra's site. Earlier it returned null for 40+ hashes. A malformed hash answers `-32602 "montra_sendStatus takes a transaction hash"` (`out/t4_sendstatus.json`). It may only answer the connection that sent, or keep records briefly; that is unknown. Treat it as a hint, never as the source of truth.

**Nonces.** Keep one strictly serialised sender per account.
- Send each transaction after the previous one has landed. Speed-up and cancel do nothing, and a second send at a nonce still on its way is refused `nonce-pending` (docs 2182, 2232).
- Up to 4 can be on their way per account (2194). A trade queued behind your own unlanded transaction is put in the shared 40-a-minute Low-value lane (2214), so do not pipeline trades.
- Never send one nonce through two paths. A transaction that loses its nonce to another of yours is a drop of your own doing, and 3 in an hour bar the account for an hour; 9 bar the whole connection (2228).

**Reconciling receipts when `montra_sendStatus` is null.**
1. Compute `hash = keccak256(signedRaw)` before sending (docs 2267).
2. Every 1-2 s, batch `eth_getTransactionReceipt` for all open hashes (≤ 50 calls per batch, docs 2191), plus `eth_getTransactionCount(addr, "latest")` for each account with an open send.
3. A receipt means landed: check `status`.
4. A nonce past n with no receipt for our hash means something else took the nonce: alert, and never assume success.
5. Neither means still pending. Resend the identical raw bytes (same hash), never a different transaction at the same nonce, and only after `not-posted` or a long silence.
6. The direct route lands in seconds (inferred). The inbox route took p50 9 s, p90 15 s, max about 2 min (market-maker mm-ops C1, lines 938-946). The RPC pauses after an inbox message has waited 3 minutes (2199).

**Gas fields.**
- Use type 2 (EIP-1559), chain 99901, `maxPriorityFeePerGas: 0`, `maxFeePerGas` ≈ 2 × the latest `baseFeePerGas` (docs 2271).
- The fee cap must be ≥ base + 10% or the send is refused `fee-low` (2233). The base fee was 0.50005-0.50085 gwei today, and the floor is `ArbGasInfo.getMinimumGasPrice` = 0.5 gwei (`out/t0_probe.json`).
- `eth_maxPriorityFeePerGas` returns 0 and `eth_gasPrice` returns 1.0 gwei, which is 2 × base. A legacy transaction at that price pays all of it.
- **The ethers v6 pitfall.** `getFeeData()` sets `maxPriorityFeePerGas = 1 gwei` whenever `eth_maxPriorityFeePerGas` fails, and the busy Montra RPC does fail reads. It then sets `maxFeePerGas = 2 × base + 1 gwei`. Because tips are charged in full, each transaction then pays 1.5 gwei instead of 0.5: three times the cost. The code is `artificialneko-api/node_modules/ethers/lib.commonjs/providers/abstract-provider.js` lines 666-671, ethers 6.17.0, re-read today. Always set all fee fields yourself from `eth_getBlockByNumber("latest").baseFeePerGas`.

**Budget for 1 dev wallet D + 25 wallets on one IPv4 connection.** Minimum times follow from the per-minute limits; "plan" leaves headroom. Gas is at 0.5 gwei.

| Step | Sends | What binds | Minimum / plan | Gas, all 25 |
| --- | --- | --- | --- | --- |
| Fund 25 (D → each, plain HYPE) | 25, all from D | D: 10/min, 4 on their way; shared Low-value 40/min | ≥ 2 min (10 + 10 + 5) / about 2.5 min at one every 6.5 s | 525k (about $0.017) |
| Launch (other researcher) | 2 typical (6 max) | D's 10/min, the connection's 20/min | finish funding ≥ 1 min earlier so D has headroom | — |
| Buy × 25 (one per wallet) | 25 | connection 20/min (minus the launch's 2 in that minute) | ≥ 60 s (18-20 + 5-7) / about 75-80 s at one every 3.1 s | about 3.8M (about $0.12) |
| Approve × 25 (token → LaunchRouter, once) | 25 | Approvals 10/min per connection, 5/min per account | ≥ 2 min (10 + 10 + 5) / about 2.5 min; interleave after each buy lands | about 1.24M (about $0.04) |
| Sell × 25 (recipient = D) | 25 | connection 20/min | ≥ 60 s / about 75 s | about 3.55M (about $0.12) |
| Sweep HYPE × 25 (each → D) | 25 | connection 20/min; shared Low-value 40/min | ≥ 60 s / about 2.5 min at 10/min, to stay polite in the shared lane | 525k (about $0.017) |
| Sweep tokens × 25 (only if not sold) | 25 | same | + 60-150 s | 1.1-1.5M |

- Buys and approvals interleaved are 50 sends, so at least 2.5 minutes at 20 a minute.
- **One full cycle** of fund, launch, buy, approve, sell and sweep is about 127 sends: 50 trades, 75 non-trade, plus the launch. It takes about 9.6M gas (about 0.0048 HYPE, $0.32) and about 10 minutes.
- **Per day**, the connection's 2,000 non-trade sends allow about 26 such cycles, and D's 600 non-trade allow 24. D's 1,500 and the connection's 6,000 sends a day are not binding.
- More connections (IPs) would multiply the per-connection limits. Whether Montra treats that as abuse is not documented; ask before relying on it. Separate IPv4 addresses in one /24 still share the /24 limits.

### Evidence

- Docs lines as cited above.
- Live `/health` at 14:59 UTC: `sends.route "direct"`, `sequencer "https://rpc.elysium.kinetiq.xyz"`, `scope "open"`, `poster null`, breaker closed with **112 trips**, `last5m.taken` 103, `lastFailure "not-taken HTTP 429"` (`out/t0_probe.json`).
- The name call to `0x…6d6f6e747261` answers `montra-rpc/1`.
- The ethers code was re-read in place.

### Unverified

- Every limit, lane and refusal shape is doc-stated. None was exercised.
- Whether the documented limits still apply in `direct` mode.
- How a sliding vs. fixed minute window behaves.
- Whether refused attempts beyond the 60-a-minute cap feed into `barred`.

## 5. Funding

### Answer

- **HyperCore → HyperEVM.** Move HYPE from the Hyperliquid spot balance to HyperEVM in the Hyperliquid app: seconds, no fee (docs 110).
- **HyperEVM → Elysium.** From a **plain EOA**, call `Inbox.depositEth()` on HyperEVM, `0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff`, with the HYPE as value. The same address is credited on Elysium (docs 112, 2290-2296). It costs only HyperEVM gas: 91,067 gas measured on 6 real deposits (92,957 estimated). That is about 0.0000091 HYPE at HyperEVM's usual 0.1 gwei; today the HyperEVM base fee was up to 0.87 gwei, so up to about 0.00011 HYPE ($0.007).
- **How long a deposit takes.** Docs say "usually under a minute (often seconds)" (docs 90, 112). Six real deposits measured today took 6, 10, 15, 22, 41 and 44 s from their HyperEVM block to their Elysium block (`out/t8_deposits.json`). Elysium reads delayed messages on a roughly 15-second cycle with occasional stalls: across all delayed messages, p50 9-10 s, p90 15-16 s, max about 2 min (market-maker mm-ops C1-C3, lines 938-966).
- **Deposits from accounts with code.** The bridge credits a deposit from an account with code to a different, aliased address on Elysium that no key controls. That includes a Safe, a smart wallet, or an EOA under an EIP-7702 delegation (docs 114). Never deposit from an exchange either (docs 114). The dev's HyperEVM wallet must be a plain, undelegated EOA. All 6 measured deposits were `depositEth` calls from EOAs credited to the same address.
- **Withdrawals back.** `ArbSys(0x…64).withdrawEth(destination)` on Elysium, carried by the RPC (docs 2170). Then wait for a confirmed assertion: `confirmPeriodBlocks` reads **86,400** on rollup `0x508c…d217` today, which is about a day at about 1 HyperEVM block a second, plus 1-3 h for the hourly checkpoint (docs 121, 2301). Then claim with `executeTransaction` on HyperEVM, using a proof from `NodeInterface.constructOutboxProof` (docs 2302). Keep 0.01 HYPE on HyperEVM for that claim (docs 116).
- **On Elysium, dev → wallet funding** is one plain HYPE transfer each. Each costs **21,000 gas** to an EOA (and to an address that was delegated earlier and later reset), with an L1 component of 0. That is 0.0000105 HYPE, about $0.0007, so 25 wallets cost about $0.017.
  - The RPC's `funds` check needs D's balance ≥ value + 21,000 × maxFee for every transfer still on its way (docs 2234).
  - Fund each wallet with its buy amount plus a gas float of about 0.001 HYPE. Actual use for buy + approve + sell + sweep is about 0.00017 HYPE, but each send's up-front check reserves gasLimit × maxFee: 0.0003 HYPE for a 300k-gas buy at 1 gwei.
- **Batching the RPC carries: none for HYPE.** A disperser or Multicall3 is refused `scope` (docs 2173). An EIP-7702 batch is refused `invalid` (2238). A smart-account sender is refused `contract-sender` (2236). The only multi-output transaction the RPC carries is a Universal Router `execute` with `PAY_PORTION` / `SWEEP` (docs 2168). That has to "really trade a Montra pool"; using it as a disperser is untested and reads as gaming the lanes, so don't.
- **Options that avoid D's 10-a-minute limit**, both direct and visible from the operator's wallet, both untested here:
  - D sends HYPE to each wallet's address on HyperEVM, which has no Montra limits, and each wallet then calls `depositEth` itself. This needs a little HyperEVM gas in each wallet.
  - D creates one retryable ticket per wallet on HyperEVM. `createRetryableTicket` is in the inbox implementation `0x748c…35f4` (selector found in its bytecode today), and the submission fee for 0 bytes was 1.2e-6 HYPE. If its auto-redeem fails, the value waits in the ticket until someone redeems it, so this needs testing first.

### Evidence

`out/t3_transfers.json`:
- `eth_estimateGas` of a plain transfer is 21,000 to a fresh EOA, to a funded EOA and to a reset 7702 address, and 21,232 to the hook contract. Earlier research measured 21,211-21,223 to live 7702-delegated holders (fee-claim findings lines 1028-1034).
- `NodeInterface.gasEstimateComponents(plain transfer)` = [21000, **0**, 500050000, **0**].
- HyperEVM reads: inbox implementation (EIP-1967 slot) `0x748c47ee…35f4` holds `depositEth`, `createRetryableTicket`, `unsafeCreateRetryableTicket` and `sendL2Message`. `depositEth` estimated at 92,957 gas. `confirmPeriodBlocks` = 86,400.

`out/t8_deposits.json`: 12 deposit transactions (type 0x64) in 49 delayed blocks out of 3,001 Elysium blocks. 6 were matched to their HyperEVM `MessageDelivered` (kind 12, selector `0x439370b1`); 2 matches were blocked by HyperEVM rate limits.

### Unverified

- A deposit or withdrawal from our own wallet (nothing sent).
- The retryable-ticket and HyperEVM fan-out options.
- That plain transfers ride the Low-value lane: doc-stated.

## 6. Sweeping

### Answer

- **Native HYPE, the max-balance recipe.**
  1. Send the sweep only after every other transaction from that wallet has landed. The RPC counts what is still on its way against the balance (docs 2234).
  2. Read `eth_getBalance(wallet, "latest")`.
  3. Pick `maxFeePerGas` between 1.1 × base and 2 × base, for example 1.2 × base ≈ 0.6 gwei. Under base + 10% is refused `fee-low` (2233), and the base fee barely moves (0.5000-0.5011 gwei).
  4. Send `value = balance − 21,000 × maxFeePerGas`, `gas = 21,000` (exact for an EOA destination, and the dev wallet is an EOA), `maxPriorityFeePerGas = 0`, type 2.
  - **There is no L1 data fee.** `gasEstimateComponents` gives `gasEstimateForL1 = 0` and `l1BaseFeeEstimate = 0`. `ArbGasInfo.getPricesInWei` charges 0 per L1 calldata byte, and receipts show `gasUsedForL1 = 0` (`out/t0_probe.json`, `out/t3_transfers.json`; earlier 409 receipts).
  - The dust left behind is 21,000 × (maxFee − base): 1.05e-6 HYPE at 1.1 × base, 1.05e-5 HYPE ($0.0007) at 2 × base.
- **Token sweep.** Prefer selling with `recipient = D` (section 1): one send in the Trades lane rather than a non-trade token transfer. Otherwise use `token.transfer(D, balanceOf)` in the Low-value lane, a non-trade send.
  - Measured: **43,753 gas** to a wallet that already holds the token, **about 61,000** to a fresh address (`out/t3_transfers.json`).
  - The docs give about 47k between settled wallets, and up to about 170k the first time two reward-earning wallets settle mid-stream, so do not hard-code it (docs 1414). Estimate it each time and add a margin.
  - On ERC-20-quoted pools the sale proceeds are the quote token: `wNVDAx.transfer` cost 44,871 to an existing holder and 62,419 to a new one (fee-claim findings lines 1044-1048).
  - The L1 component of a token transfer is also 0 (`gasEstimateComponents` [60979, 0, …]).
- **Holder rewards.** A wallet that held a reward-paying token accrues `earned` in the quote. `token.claimRewards(address to)` can pay it straight to D (docs 1464). It is carried as a call to a Montra token; its lane is probably Money leaving (docs 2211), which is inferred. Keepers may also push rewards into EOAs at any time (docs 1465), so a swept wallet can collect dust again later.

### Evidence

`out/t3_transfers.json`: `eth_call` with fee fields applies the up-front check `value + gasLimit × maxFeePerGas ≤ balance`. At maxFee = 2 × base, 1.1 × base + 1 wei and 1 × base, `value = balance − 21,000 × maxFee` passed. The same value + 1 wei failed `insufficient funds for gas * price + value … want balance + 1`.

### Unverified

- A real sweep landing.
- The RPC's own `funds` arithmetic for transactions on their way: doc-stated.

## 7. Alternative send paths

### What is known

- **LiquidV's deployer** `0x0363…0529` had 21 Elysium transactions on 2026-11-10. 20 of them ran in sequencer blocks, not through the inbox (`liquidv-terminal/research_notes/LiquidV terminal recreation/onchain_footprint.md` §5, lines 183-233). They include:
  - a Safe created via SafeProxyFactory;
  - deployments through CreateX;
  - plain CREATE deployments: the V2 implementation and the oracle;
  - `ArbRetryableTx.redeem`.

  The Montra RPC refuses all of these (`scope`, docs 2173). LiquidV's creator also launched with an EIP-7702 type-4 bundle in a sequencer block, which the RPC refuses as `invalid` (docs 2238; same file, lines 60-65). So an ordinary EOA reached the sequencer, deploys included, without the inbox and without the Montra RPC. Which endpoint it used is not known.
- **Today** (`out/t5_deploys.json`), in 1,000 recent blocks (3,538 user transactions):
  - 2 contract creations (`to = null`, legacy type 0) from an EOA now under an EIP-7702 delegation, both in sequencer blocks;
  - 44 type-4 transactions.

  Some public path still accepts deploys and EIP-7702 transactions today. Earlier research found that 99.7%+ of Montra swaps, and 69 of 69 outside-liquidity transactions, reach the sequencer directly (market-maker README).
- **Kinetiq's documents** (`liquidv-terminal/evidence/feasibility/downloads/kinetiq-*.txt`) say:
  - "Deploying is forge create or hardhat deploy against your Alchemy RPC URL";
  - the public RPC `https://rpc.elysium.kinetiq.xyz` is shared, so "use a provider endpoint for production traffic";
  - ordering is "by priority fee within each block, with no privileged lanes".

  This contradicts Montra's "direct access is limited to a few parties" (docs 2155) and "most RPCs may not get them through" (docs 128).
- **The Conduit node** (`rpc-elysium-mainnet.t.conduit.xyz`, the CNAME behind `rpc.elysium.kinetiq.xyz`) answers reads: eth_chainId 99901 and a Nitro client. Under load it answers `-32017 "Rate Limit Exceeded. Please get an api key at https://app.conduit.xyz/nodes"` (market-maker mm-ops C23 review, lines 1161-1169). The Montra RPC's own `direct` route sends through it, and its `lastFailure` "not-taken HTTP 429" is that node's rate limit (`out/t0_probe.json`).
- **Locally**, this network's DNS sinkholes `rpc.elysium.kinetiq.xyz`. Resolve it with DNS-over-HTTPS, or use the Conduit hostname directly, and never turn off TLS verification (market-maker README).

### What is untested

- Whether Alchemy `elysium-mainnet` (it needs a key) or the Conduit node accepts `eth_sendRawTransaction` from our EOA: for an ordinary transfer, a LaunchRouter swap, or a contract deploy.
- At what latency and rate limits, and whether either filters transactions.
- For the console, a direct path matters only for:
  - same-block buys after a launch;
  - throughput beyond the per-IP limits;
  - deploys and batching.

  Everything else is within the Montra RPC's scope.
- Mixing paths per account invites nonce races and `barred` (docs 2228). If a direct path is ever used, give it its own accounts.
- Deciding this takes one tiny test send, and only with the user's go-ahead.

---

## Implementation notes for the console

### Addresses: read them at start-up, never hard-code

From the registry `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7`, using `get(bytes32)` with the name ASCII right-padded:

| Name | Value today |
| --- | --- |
| `router` | `0xc6E9…3A157` |
| `lens` | `0xb4c2…87d4` |
| `factory` | `0x38D3…cD15` |
| `poolManager` | `0xE2e1…23F1` |
| `universalRouter` | `0xA13f…4b45` |
| `permit2` | `0x0000…78BA3` |
| `quoter` | `0x379F…14f5` |
| `hooks()` | `[0x6b12…F8EC]` |

The HyperEVM inbox is `0xce59…2cff`.

### Calldata recipes (ethers v6 / viem shapes)

```js
// key: from hook.poolKey(poolId) or lens.tokenView(token).key; check registry.isKnownHook(key.hooks)
// qic0 = lens.tokenView(token).config.quoteIsCurrency0   (true for HYPE, MONTRA; usually false for KNTQ)
const key = [currency0, currency1, 0x800000, 200, hook];

// QUOTE (eth_call at "latest", or a pinned block)
quoteExactIn(key, zeroForOne, amountIn)                 // buy: zeroForOne = qic0 ; sell: zeroForOne = !qic0

// BURST: minimum for wallet k of a planned run, all quoted at one block
minOut_k = (quote(S_k) - quote(S_{k-1})) * (1_000_000n - slipPips) / 1_000_000n   // S_k = sum of amountIn of buys 1..k

// BUY with HYPE (wallet Wk)
to: router, value: amountIn,
data: swapExactIn([key, true, amountIn, minOut, Wk, latestTs + 20n])

// BUY with an ERC-20 quote: once quote.approve(router, max), then
to: router, value: 0n, data: swapExactIn([key, qic0, amountIn, minOut, Wk, latestTs + 20n])

// APPROVE for selling (once per wallet per token): Approvals lane
to: token, value: 0n, data: approve(router, MaxUint256)          // ~49.4k gas; spender is LaunchRouter, not Permit2

// SELL 100% with the proceeds paid straight to the dev wallet
bal = token.balanceOf(Wk) @latest ; q = quoteExactIn(key, !qic0, bal)
to: router, value: 0n, data: swapExactIn([key, !qic0, bal, q * (1 - s), DEV, latestTs + 20n])

// SWEEP native HYPE (after everything else from Wk has landed)
maxFee = base * 12n / 10n ; to: DEV, value: balance - 21000n * maxFee, gas: 21000, data: "0x"

// SWEEP tokens (only if not sold)
to: token, data: transfer(DEV, balanceOf(Wk))                    // estimate each time: ~43.7k-61k, up to ~170k
```

### Gas fields, on every transaction

- Type 2, `chainId: 99901`, `maxPriorityFeePerGas: 0n`, `maxFeePerGas: 2n * latest.baseFeePerGas` (never below 1.1 × base), and an explicit `nonce`.
- Gas limits:

  | Transaction | Gas limit |
  | --- | --- |
  | Plain HYPE to an EOA | exactly 21,000; ≤ 100,000 if the target has code |
  | Swaps | `eth_estimateGas` × 1.25, cap about 300k (buys 134.5-224k, sells about 140k, ERC-20-quote buys about 233k, +3k inside a window) |
  | Approvals | about 60k |
  | Pre-signed buys | fixed 300k |
  | Any transaction | ≤ 32M |

- Do not let ethers fill the fee fields (the 1 gwei fallback) or pick type 0. A legacy transaction at `eth_gasPrice` (1 gwei) pays 2 × base.

### Pacing to stay inside the limits (one IPv4 connection)

- **Global send scheduler.** At most 18-19 sends in any rolling 60 s across all wallets, with ≥ 3.1 s between sends. At most 9 approvals a minute. At most 60 attempts a minute, retries included.
- **Per wallet.** At most 9 sends a minute, one at a time, the next only after the previous landed. No pipelining, which would push trades into the shared Low-value lane.
- **Dev wallet.** Funding at one every 6.5 s (≤ 9 a minute), done ≥ 60 s before it signs the launch.
- **Shared Low-value lane** (40 a minute for everyone): keep the console's transfers and sweeps at ≤ 10 a minute, and treat `all-low-minute` as a back-off by `retryAfter`.
- **Burst plan for 25 wallets after a launch.**
  1. Wait for the launch receipt.
  2. Read `buyFeeSchedule`. If a window is open, wait until the latest block's time ≥ `endsAt`.
  3. Quote S_1..S_25 at one block.
  4. Send about 18 buys in the first minute and 7 in the next. Re-quote any wallet whose send was refused for a stale minimum, and re-sign at the same nonce.
  5. Send each wallet's approval right after its buy lands.
- **Daily ceilings.** About 26 full 25-wallet cycles a day per connection, and 24 by the dev wallet's 600 non-trade sends.

### Error handling, keyed on `data.montra` (docs 2220-2239)

| `data.montra` | Action |
| --- | --- |
| `limit`, `busy`, `nodes`, `in-flight`, `budget`, `paused` | Wait `retryAfter`; check `GET /health` `sends.reason` |
| `nonce-low`, `nonce-high` | Use `next` |
| `nonce-pending` | Never resend at that nonce |
| `nonce-blocked` | Re-sign at `next` (its transaction was dropped) |
| `not-posted` | Reconcile (receipt and nonce) before anything else, then resend the identical raw bytes |
| `fee-low` | Raise to `need` |
| `funds` | Top up |
| `scope`, `invalid`, `contract-sender` | Permanent: fix the transaction |
| `barred` | Stop that account for 1 h and alert |
| A revert with `data` but no code | Decode (`PoolNotInitialized` 0x486aa307 = launch not yet visible; `TooLittleReceived` 0x4e86d23a = re-quote; `Expired` 0xf80dbaea = re-sign) |

### Pitfalls

1. **The ethers 1 gwei tip fallback** triples the cost, because tips are charged in full (60 of 60 today; docs 2271 is out of date).
2. **`value` must equal `amountIn` exactly** on HYPE buys, and be 0 on sells and ERC-20 buys (`IncorrectValue`).
3. **The sell approval is its own transaction to LaunchRouter.** There is no permit, and Permit2 is only for the Universal Router. Approvals have their own lane: 5 a minute per wallet, 10 a minute per connection.
4. **Quote bursts cumulatively.** A per-wallet quote at one block overstates later buys by several percent.
5. **Never buy inside an anti-snipe window.** In the launch second a buy gets about 1% of the tokens. Price buys from `buyTaxRate` / `buyEffectiveTotalFee`, never from `taxBps` / `sellTaxRate`.
6. **Don't send buys before the launch is visible.** The Montra RPC refuses them, and every attempt counts against the 60 a minute. Poll for the launch receipt instead.
7. **25 buys cannot fit in one minute from one IP** (20 a minute per connection, and the launch uses some of that minute). Expect 75 s or more.
8. **`montra_sendStatus` returns null.** Reconcile from receipts and nonces, and keep one send path per account to avoid `barred` (3 drops an hour per account, 9 per connection).
9. **Sweep only after everything else has landed.** Use value = balance − 21,000 × maxFee, with maxFee ≥ 1.1 × base. Plain transfers to code addresses are capped at 100,000 gas.
10. **Deposit only from a plain, undelegated HyperEVM EOA.** Deposits from code accounts, including 7702-delegated EOAs, are credited to an unreachable aliased address (docs 114).
11. **Keep the console's wallets plain EOAs**, never delegated. A type-4 transaction is `invalid` through the RPC.
12. **The route is undocumented and changes.** `/health` showed `direct` with 112 breaker trips today, while the docs describe the inbox. If `sends.route` changes, widen deadlines: the inbox route waits p50 9 s and up to about 2 min, in public.
13. **The Montra RPC's read budget is per IP** (6,000 weight a minute; an `eth_call` weighs 2, `eth_getLogs` 10) and it answers 429 under load. Batch receipt polling at ≤ 50 calls per batch, and keep `eth_getLogs` to ≤ 10,000 blocks with an address and a topic.

## Files

- `evidence/trading/scripts/`: `lib.js` (read-only helper that refuses any send or sign method), `t0_probe.js` (chain, fees, registry, `/health`), `t1_launches.js` / `t1b_aggregate.js` / `t1c_summary.js` / `t1d_details.js` / `t1e_failed.js` (launch-block scans), `t2_trade.js` / `t2b_allowance_antisnipe.js` / `t2c_sequence.js` (trade recipes, allowances, anti-snipe, burst quoting), `t3_transfers.js` (transfer gas, sweep arithmetic, HyperEVM reads), `t4_sendstatus.js`, `t5_deploys.js`, `t7_ordering.js`, `t8_deposits.js`.
- `evidence/trading/out/`: each script's JSON output, plus `t6_poolid_check.txt` and `t1f_antisnipe_timing.json`.
- `evidence/trading/downloads/`: Montra docs and ABIs downloaded at 15:00 UTC, identical to `docs/montra/`.
