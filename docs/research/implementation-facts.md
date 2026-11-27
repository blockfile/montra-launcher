# Implementation facts for montra-launcher

Checked on 2026-11-27, about 15:40-16:00 UTC, for the engineers building the console described in [../superpowers/specs/2026-11-27-montra-launcher-console-design.md](../superpowers/specs/2026-11-27-montra-launcher-console-design.md). Everything here was checked read-only, with `eth_call`, `eth_estimateGas`, `eth_getLogs` and other reads, plus one `GET` of the RPC's `/health`. Nothing was signed, sent or POSTed. Elysium head during the checks: 11,661,191-11,664,513.

**Conventions**

- **"docs N"** means line N of [docs/montra/llms-full.txt](../montra/llms-full.txt), sha256 `62a81e9927f6e9cad8bf8f70ce7c0914ee91fbc1dc5b9de248613ddb6a762545`. It is byte-identical to the live download of the same day (`research/launcher/evidence/launch/out/docs_diff.txt`).
- **ABIs** come from [docs/montra/abis.json](../montra/abis.json), sha256 `8f4ea0537eacd12075009c97b2a6adbe167f1a7fb949fcdffdfe7474c23704d2`, `from: "elysium-launchpad-contract 971ade7"`.
- **ethers** is **6.17.0**. Every selector and topic below was computed with it.
- **Scripts and raw outputs** live in `D:\projects\montra\research\launcher\evidence\facts\`. They are referred to below as `facts/scripts/*.js` and `facts/out/*`.
  - `f01_fragments.js` (offline): the fragments and selectors.
  - `f02_live.js`: the registry, the menu, the quotes, the lens views and `/health`.
  - `f03_vectors.js`: the prediction vectors, offline and cross-checked on chain.
  - `recipes.js`: the pure calldata builders that section 4 pastes from.
  - `f04_recipes_sim.js` and `f05_erc20_buy.js`: every recipe simulated.
  - `f06_offline.js` (offline): the pasteable vector check, the type-2 object, `parseError`.
  - `f07_quote_gas.js`: approve and transfer gas on the quote ERC-20s.
  - They reuse the trading evidence's read-only RPC guard (`research/launcher/evidence/trading/scripts/lib.js`), which refuses any method outside a read allow-list.
- **Earlier evidence.** `s01`-`s08` are the launch-path research's scripts and outputs, and `t0`-`t8` are the trading research's: `D:\projects\montra\research\launcher\evidence\launch\` and `...\trading\`. Every path starting with `research/` is relative to `D:\projects\montra`.
- **Addresses** below are today's values, so tests can use them as fixtures. The console reads them live from the registry (design §2.4) and never hard-codes them.

---

## 0. Today's address book (fixtures only; read live in code)

Read at block 11,661,191 from the registry `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` (`facts/out/f02_live.json`):

| Name | Value |
| --- | --- |
| `factory` | `0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15` (UUPS proxy) |
| `lens` | `0xb4c202910C40C3A83F6C55683460790AaEc487d4` |
| `router` | `0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157` (LaunchRouter) |
| `poolManager` | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` |
| `quoteRegistry` | `0x91756E3174d58482FbE59E1162573A69519c60Eb` |
| `universalRouter` | `0xA13f7611115752DEB2B13813BDDE16A5073e4b45` |
| `permit2` | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| `quoter` | `0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5` |
| `protocolVault` | `0x775f596B9D78aDDC48cAf7fC5316D79d2D4Fa68E` (also `launchFeeRecipient()`) |
| `montra` | `0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327` |
| `hooks()` | `[0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC]` |
| `getModuleSet(0)` | hook `0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC`, tokenMaster `0x10B0292Fb853966d3039D80BbEF98B1A9507F55F`, splitterMaster `0x02590b55416E03FE7a3413b4e8A6BbD7E9326A6B`, exists `true` |
| factory state | `launchEnabled()` true, `launchFee()` 0, `configCount()` 406, `moduleSetCount()` 1, `HOLDERS()` `0x0000000000000000000000000000000000000001` |

An unset key answers `0x0000000000000000000000000000000000000000` (checked with `get("nonexistent")`; docs 473). `isKnownHook(0x…dEaD)` is false.

---

## 1. ABI fragments (ethers v6 human-readable)

The strings are produced by ethers' `Fragment.format('full')` from `abis.json`, not typed by hand. Each was round-tripped: `FunctionFragment.from(string)` gives the same selector and the same output types (`facts/out/f01_fragments.txt`). They can go straight into `new ethers.Interface([...])`.

### 1.1 LaunchpadRegistry

```js
const REGISTRY_ABI = [
  'function get(bytes32 key) view returns (address)',           // 0x8eaa6ac0
  'function isKnownHook(address) view returns (bool)',          // 0xfc40113f
  'function hooks() view returns (address[])',                  // 0xcd7033c4
];
```

**Name keys.** A key is the name's ASCII, right-padded with zeros to 32 bytes (docs 473). In ethers that is `ethers.encodeBytes32String(name)`, and it matches the manual padding for every name below.

| Name | `bytes32` key |
| --- | --- |
| `factory` | `0x666163746f727900000000000000000000000000000000000000000000000000` |
| `lens` | `0x6c656e7300000000000000000000000000000000000000000000000000000000` |
| `router` | `0x726f757465720000000000000000000000000000000000000000000000000000` |
| `poolManager` | `0x706f6f6c4d616e61676572000000000000000000000000000000000000000000` |
| `quoteRegistry` | `0x71756f7465526567697374727900000000000000000000000000000000000000` |
| `universalRouter` | `0x756e6976657273616c526f757465720000000000000000000000000000000000` |
| `permit2` | `0x7065726d69743200000000000000000000000000000000000000000000000000` |
| `quoter` | `0x71756f7465720000000000000000000000000000000000000000000000000000` |
| `protocolVault` | `0x70726f746f636f6c5661756c7400000000000000000000000000000000000000` |
| `montra` | `0x6d6f6e7472610000000000000000000000000000000000000000000000000000` |

The calldata of `get("factory")` is `0x8eaa6ac0666163746f727900000000000000000000000000000000000000000000000000`.

### 1.2 LaunchFactory

```js
const FACTORY_ABI = [
  // 0x579ba2d5 — the 12 LaunchParams fields in ABI order (docs 1378-1395, 1609-1624)
  'function launch((string name, string symbol, string metadataURI, (string logo, string description, (string telegram, string twitter, string discord, string website, string extra) socials) profile, uint256 configId, uint256 supply, bytes32 salt, address[] feeRecipients, uint16[] feeShares, uint256 firstBuyAmount, uint256 firstBuyMinOut, (uint256 deadline, uint8 v, bytes32 r, bytes32 s) permit) p) payable returns (address token, bytes32 poolId)',
  'function launchEnabled() view returns (bool)',               // 0x236a4afb
  'function launchFee() view returns (uint256)',                // 0xcf3cf573
  'function launchFeeRecipient() view returns (address)',       // 0xbdac5f5f
  'function configCount() view returns (uint256)',              // 0xa0620634
  'function moduleSetCount() view returns (uint256)',           // 0x9d5fd721
  // 0xa81b2f8d
  'function getConfig(uint256 id) view returns ((uint256 moduleSetId, address quote, uint256 baseSupply, int24 tickSpacing, int24 startTick, uint24 graduationTicks, uint24 lpLineTicks, uint24 totalFeePips, uint24 totalFeeMinPips, uint24 protocolFeePips, uint24 lpFeePips, uint24 earlyBuyFeeStartPips, uint32 earlyBuyFeeWindow, address liquidityPolicy, bool liquiditySealed, uint32 streamDuration, uint16 pushBountyBps, uint128 pushFloor, bool enabled, bool exists) cfg)',
  'function getModuleSet(uint256 id) view returns ((address hook, address tokenMaster, address splitterMaster, bool exists) mods)', // 0x412ef363
  'function predictTokenAddress(address sender, bytes32 salt, uint256 configId) view returns (address)', // 0x9944787d
  'function predictSplitterAddress(uint256 configId, bytes32 poolId) view returns (address)',            // 0x00325ba4
  'function HOLDERS() view returns (address)',                  // 0x4ef5e645
  'function quoteRegistry() view returns (address)',            // 0xa0e5a3e2
  'function poolManager() view returns (address)',              // 0xdc4c90d3
  // topic0 0x4961817ce3ab7655aeb0a1693c07f08a5b793c56901461b33bb3753758244c6f
  'event TokenLaunched(address indexed token, address indexed creator, bytes32 indexed poolId, uint256 configId, address quote, bool quoteIsCurrency0, uint256 supply, int24 startTick, address feeRecipient, bool feeLocked, uint256 firstBuyIn, uint256 firstBuyOut)',
  // topic0 0xd8345b9038ee26388c6164d1c845c97132c356f1a6abb1e4d1282a1912238779
  'event FeeSplitterDeployed(bytes32 indexed poolId, address indexed splitter, address[] recipients, uint16[] shares)',
];
```

**The `LaunchParams` tuple, field by field, in order:**

1. `name` (string)
2. `symbol` (string)
3. `metadataURI` (string)
4. `profile`, a tuple:
   - `logo` (string)
   - `description` (string)
   - `socials`, a tuple: `telegram`, `twitter`, `discord`, `website`, `extra` (all string)
5. `configId` (uint256)
6. `supply` (uint256)
7. `salt` (bytes32)
8. `feeRecipients` (address[])
9. `feeShares` (uint16[])
10. `firstBuyAmount` (uint256)
11. `firstBuyMinOut` (uint256)
12. `permit`, a tuple: `deadline` (uint256), `v` (uint8), `r` (bytes32), `s` (bytes32)

**`getConfig` → `LaunchConfig`, 20 fields** (docs 1584-1608):

| # | Field | Type |
| --- | --- | --- |
| 1 | `moduleSetId` | uint256 |
| 2 | `quote` | address |
| 3 | `baseSupply` | uint256 |
| 4 | `tickSpacing` | int24 |
| 5 | `startTick` | int24 |
| 6 | `graduationTicks` | uint24 |
| 7 | `lpLineTicks` | uint24 |
| 8 | `totalFeePips` | uint24 |
| 9 | `totalFeeMinPips` | uint24 |
| 10 | `protocolFeePips` | uint24 |
| 11 | `lpFeePips` | uint24 |
| 12 | `earlyBuyFeeStartPips` | uint24 |
| 13 | `earlyBuyFeeWindow` | uint32 |
| 14 | `liquidityPolicy` | address |
| 15 | `liquiditySealed` | bool |
| 16 | `streamDuration` | uint32 |
| 17 | `pushBountyBps` | uint16 |
| 18 | `pushFloor` | uint128 |
| 19 | `enabled` | bool |
| 20 | `exists` | bool |

**`getModuleSet` → `ModuleSet`:** `(address hook, address tokenMaster, address splitterMaster, bool exists)`.

#### Every custom error a launch can revert with

The launch-path errors are listed first. "Seen" means the revert was produced in simulation, by s04 or f04.

| Error | Selector | Seen | When |
| --- | --- | --- | --- |
| `IncorrectValue()` | `0xd2ade556` | yes | value ≠ fee + first buy (HYPE row); value ≠ fee (ERC-20 row) |
| `LaunchesPaused()` | `0x07b3e48e` | no (cannot be produced read-only) | `launchEnabled()` false |
| `ConfigDisabled()` | `0x33eeccd9` | yes (row 80) | row not enabled |
| `InvalidConfigId()` | `0x0de68793` | yes (row 406) | id ≥ `configCount()` |
| `QuoteNotEnabled(address quote)` | `0x0cd9bd63` | no (cannot be produced read-only) | quote switched off in the QuoteRegistry |
| `EmptyString()` | `0xecd7b0d1` | yes | empty name or symbol |
| `SupplyOutOfRange(uint256 supply)` | `0xaa2570f9` | yes | supply not 0 and outside 1e9-1e15 whole tokens |
| `SupplyNotWholeCoins(uint256 supply)` | `0x69e2ab2c` | yes | supply not a multiple of 1e18 |
| `FirstBuySlippage(uint256 received, uint256 minimum)` | `0xccaf07eb` | yes | first buy returned fewer than `firstBuyMinOut`; this is the quote trick of §4.3 |
| `InvalidFeeRoute()` | `0x7249c41a` | yes | one recipient with a share ≠ 10000; length mismatch; `[0x0]` alone on an ERC-20 row |
| `InvalidFeeRecipient()` | `0x768dc598` | yes | hook, factory, PoolManager, vault, the row's quote (HYPE's is `0x0`), another launch's token or splitter |
| `InvalidRecipients()` | `0xbabd62da` (**FeeSplitter's** error, bubbled through `launch`) | yes | split of more than 4 slots, sum ≠ 10000, a 0 share, a duplicate, `0x0` on an ERC-20 row |
| `FailedDeployment()` | `0xb06ebf3d` | yes | this sender already used this salt (the CREATE2 address is taken) |
| `PermitFailed()` | `0xb78cb0dd` | yes (junk permit) | bad EIP-2612 permit |
| `SafeERC20FailedOperation(address token)` | `0x5274afe7` | no | quote ERC-20 transfer failed without its own error |
| `LaunchFeeTransferFailed()` | `0x3c2285ca` | no | the fee could not be forwarded |
| `SeedLiquidityZero()` | `0xea094f2b` | no | abnormal terms |
| `SeedLiquidityAboveTickCap(uint128 liquidity, uint128 cap)` | `0x7cdceab0` | no | abnormal terms |
| `InvalidStartTick(int24 startTick)` | `0x3eeac6dd` | no | abnormal terms |
| `TickOutOfRange(int256 tick)` | `0x257a22de` | no | abnormal terms |
| `UnknownModuleSet()` | `0xb7f3391b` | no | the row names a missing module set |
| `ModuleMismatch()` | `0x2965c3e7` | no | inferred from the name only |
| `ReentrancyGuardReentrantCall()` | `0x3ee5aeb5` | no | reentrancy |
| `InsufficientBalance(uint256 balance, uint256 needed)` | `0xcf479181` | no | OpenZeppelin Create2/Clones value check; not expected (the clone gets no value) |
| `ZeroAddress()` | `0xd92e233d` | no | inferred from the name only |

**Owner and upgrade errors.** These are in the same ABI but cannot come from a plain `launch`. Map them to a generic message:

| Error | Selector |
| --- | --- |
| `AddressEmptyCode(address target)` | `0x9996b315` |
| `ERC1967InvalidImplementation(address implementation)` | `0x4c9c8ce3` |
| `ERC1967NonPayable()` | `0xb398979f` |
| `FailedCall()` | `0xd6bda275` |
| `InvalidConfig()` | `0x35be3ac8` |
| `InvalidInitialization()` | `0xf92ee8a9` |
| `InvalidTickSpacing(int24 tickSpacing)` | `0xb9178e01` |
| `NothingToCollect()` | `0x7b2c2fef` |
| `NotInitializing()` | `0xd7e6bcf8` |
| `NotPoolManager()` | `0xae18210a` |
| `NotRecipient()` | `0x586d3357` |
| `OwnableInvalidOwner(address owner)` | `0x1e4fbdf7` |
| `OwnableUnauthorizedAccount(address account)` | `0x118cdaa7` |
| `OwnershipCannotBeRenounced()` | `0x2fab92ca` |
| `SplitterNotSet()` | `0xfef4d43d` |
| `UUPSUnauthorizedCallContext()` | `0xe07c8dba` |
| `UUPSUnsupportedProxiableUUID(bytes32 slot)` | `0xaa1d49a4` |
| `WrongPoolManager()` | `0x8d0e9174` |

**Non-factory reverts a launch can also return:**

- **The quote token's own errors**, for an ERC-20 first buy without enough allowance. For example `Error(string)` `0x08c379a0` "ERC20: insufficient allowance" (seen for wNVDAx and KNTQ), or OpenZeppelin's `ERC20InsufficientAllowance` `0xfb8f41b2`.
- **A hook refusal**, wrapped in `WrappedError(address,bytes4,bytes,bytes)` `0x90bfb865` (docs 579). It was not reached even at a 20,000 HYPE first buy.
- **A node error, not a revert**, when the balance is short: `insufficient funds for gas * price + value: address … have … want … (supplied gas …)` (s04, and §5.4).

### 1.3 PoolManager (Uniswap v4)

```js
const POOL_MANAGER_ABI = [
  // topic0 0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438
  'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)',
  'error PoolNotInitialized()',                                           // 0x486aa307
  'error SwapAmountCannotBeZero()',                                       // 0xbe8b8507
  'error CurrenciesOutOfOrderOrEqual(address currency0, address currency1)', // 0x6e6c9830
  'error WrappedError(address target, bytes4 selector, bytes reason, bytes details)', // 0x90bfb865
  'error UnexpectedRevertBytes(bytes revertData)',                        // 0x6190b2b0 (V4Quoter's wrapper)
  'error HookCallFailed()',                                               // 0xa9e35b2f (WrappedError.details)
  'error SafeCastOverflow()',                                             // 0x93dafdf1
];
```

`Initialize` is emitted by the PoolManager address, with `fee = 8388608` (`0x800000`) and `tickSpacing = 200`. LiquidV's carries `sqrtPriceX96 = 385350023123796245667272766987274` and `tick = 169800`.

### 1.4 LaunchRouter

```js
const ROUTER_ABI = [
  // 0x9bfaf204
  'function swapExactIn(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bool zeroForOne, uint128 amountIn, uint128 minAmountOut, address recipient, uint256 deadline) s) payable returns (uint256 amountOut)',
  // 0x9efe7d00 — NOT view: call it with eth_call / contract.quoteExactIn.staticCall (docs 566)
  'function quoteExactIn((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bool zeroForOne, uint128 amountIn) returns (uint256)',
  // topic0 0x5043cc41177fc7cb8a163591546ef032894638bdab626da1de308543ebcd8055
  'event Swapped(bytes32 indexed poolId, address indexed sender, address indexed recipient, bool zeroForOne, uint256 amountIn, uint256 amountOut)',
  'error Expired(uint256 deadline)',                               // 0xf80dbaea
  'error IncorrectValue()',                                        // 0xd2ade556
  'error InvalidRecipient()',                                      // 0x9c8d2cd2  (recipient = the router)
  'error ZeroAddress()',                                           // 0xd92e233d
  'error TooLittleReceived(uint256 amountOut, uint256 minAmountOut)', // 0x4e86d23a
  'error RefundFailed()',                                          // 0xf0c49d44
  'error SafeERC20FailedOperation(address token)',                 // 0x5274afe7
  'error UnexpectedRevert(bytes reason)',                          // 0xc47bc67c  (quoteExactIn only)
  'error QuoteResult(uint256 amountOut)',                          // 0x17080d7e  (internal to quoting)
  'error ReentrancyGuardReentrantCall()',                          // 0x3ee5aeb5
  'error NotPoolManager()',                                        // 0xae18210a
];
```

**How `swapExactIn` and `quoteExactIn` revert.** `PoolNotInitialized` is **not** a LaunchRouter error. It is the PoolManager's `0x486aa307`, and the two router calls deliver it differently:

- **`swapExactIn`** passes it through unwrapped. Observed raw error: `{"code":3,"message":"execution reverted","data":"0x486aa307"}`.
- **`quoteExactIn`** wraps it as `UnexpectedRevert(0x486aa307)`, whose data is `0xc47bc67c…`.

**Other reverts seen on swaps** (f04, t2):

- `ERC20InsufficientAllowance(spender = LaunchRouter, allowance, needed)` `0xfb8f41b2`: a sell without approval.
- `ERC20InsufficientBalance` `0xe450d38c`: an amount above the balance.
- `SwapAmountCannotBeZero` `0xbe8b8507`: an amount of 0.
- `Error("ERC20: insufficient allowance")`: KNTQ as an ERC-20 input without approval.

### 1.5 LaunchLens

```js
const LENS_ABI = [
  // 0x72d9d212 — PoolView, 50 words (docs 1509)
  'function tokenView(address token) view returns (((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, (uint24 totalFeePips, uint24 lpFeePips, uint24 protocolFeePips, bool exists, bool quoteIsCurrency0, bool liquiditySealed, bool seeded, bool feeLocked, uint40 earlyBuyFeeUntil, int24 graduationTick, int24 lpLineTick, uint8 stage, uint32 lpCrossedAt, uint16 lpHeldSeconds, uint24 totalFeeMinPips, uint24 totalFeeMaxPips, address liquidityPolicy, int24 seedTickLower, int24 seedTickUpper, uint24 earlyBuyFeeStartPips, uint32 earlyBuyFeeWindow, uint128 seedLiquidity, address recipient) config, uint160 sqrtPriceX96, int24 tick, uint24 poolLpFee, uint128 activeLiquidity, uint24 totalFee, uint24 lpFee, uint24 protocolFee, uint24 creatorFee, uint256 effectiveTotalFee, uint24 buyFee, uint256 buyEffectiveTotalFee, uint24 coreProtocolFeeZeroForOne, uint24 coreProtocolFeeOneForZero, uint256 pendingCreator, uint256 tab, uint256 harvestableQuote, uint256 harvestableToken, uint256 pendingProtocol, uint256 graduationProgressBps, uint256 lpLineProgressBps, uint256 lpLineHeldSeconds, uint256 lpLineHoldSeconds))',
  // 0x1685e6f8 — same PoolView by (hook, poolId); returned bytes identical to tokenView for LiquidV
  'function poolView(address hook, bytes32 poolId) view returns (((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, (uint24 totalFeePips, uint24 lpFeePips, uint24 protocolFeePips, bool exists, bool quoteIsCurrency0, bool liquiditySealed, bool seeded, bool feeLocked, uint40 earlyBuyFeeUntil, int24 graduationTick, int24 lpLineTick, uint8 stage, uint32 lpCrossedAt, uint16 lpHeldSeconds, uint24 totalFeeMinPips, uint24 totalFeeMaxPips, address liquidityPolicy, int24 seedTickLower, int24 seedTickUpper, uint24 earlyBuyFeeStartPips, uint32 earlyBuyFeeWindow, uint128 seedLiquidity, address recipient) config, uint160 sqrtPriceX96, int24 tick, uint24 poolLpFee, uint128 activeLiquidity, uint24 totalFee, uint24 lpFee, uint24 protocolFee, uint24 creatorFee, uint256 effectiveTotalFee, uint24 buyFee, uint256 buyEffectiveTotalFee, uint24 coreProtocolFeeZeroForOne, uint24 coreProtocolFeeOneForZero, uint256 pendingCreator, uint256 tab, uint256 harvestableQuote, uint256 harvestableToken, uint256 pendingProtocol, uint256 graduationProgressBps, uint256 lpLineProgressBps, uint256 lpLineHeldSeconds, uint256 lpLineHoldSeconds) v)',
  // 0x29421ac7 — the anti-snipe schedule in one read; all zero for a pool without a window (docs 1020, 1436)
  'function buyFeeSchedule(address hook, bytes32 poolId) view returns (uint24 startPips, uint24 endPips, uint40 startsAt, uint40 endsAt, uint24 nowPips)',
  // 0xcd940e0a — the pool a row opens on, before any pool exists (docs 1402, 841)
  'function seedPreview(address factory, uint256 configId, uint256 supply) view returns (int24 startTick, (int24 tickLower, int24 tickUpper, uint128 liquidity) seed)',
  // 0xc1063b3d — a sale's (and an out-of-window buy's) fee
  'function feeBreakdown(address hook, bytes32 poolId) view returns (uint24 total, uint24 lp, uint24 protocol, uint24 creator, uint256 effectiveTotal)',
];
```

**Calls that revert with no data.** `tokenView` of an address that is not a launch reverts with no data, as docs 547 say. Observed: `{"code":3,"message":"execution reverted","data":"0x"}`. The lens ABI's own errors:

| Error | Selector |
| --- | --- |
| `UnknownPool()` | `0xf7139e33` |
| `SupplyOutOfRange(uint256)` | `0xaa2570f9` |
| `SupplyNotWholeCoins(uint256)` | `0x69e2ab2c` |
| `InvalidStartTick(int24)` | `0x3eeac6dd` |
| `InvalidTickSpacing(int24)` | `0xb9178e01` |
| `SeedLiquidityZero()` | `0xea094f2b` |
| `SeedLiquidityAboveTickCap(uint128,uint128)` | `0x7cdceab0` |
| `TickOutOfRange(int256)` | `0x257a22de` |

**LiquidV's `tokenView`, decoded** (block about 11,661,191). This is what the console reads after a launch:

```
key      { currency0: 0x0000000000000000000000000000000000000000, currency1: 0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D,
           fee: 8388608, tickSpacing: 200, hooks: 0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC }
config   { totalFeePips 20000, lpFeePips 3000, protocolFeePips 4000, exists true, quoteIsCurrency0 true, liquiditySealed false,
           seeded true, feeLocked false, earlyBuyFeeUntil 0, graduationTick 141600, lpLineTick 120200, stage 4, lpCrossedAt 1795035316,
           lpHeldSeconds 407, totalFeeMinPips 11000, totalFeeMaxPips 20000, liquidityPolicy 0x0, seedTickLower -887200,
           seedTickUpper 169800, earlyBuyFeeStartPips 0, earlyBuyFeeWindow 0, seedLiquidity 205600513195795932137885,
           recipient 0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D }
sqrtPriceX96 11351577931620029281481672628524, tick 99300, poolLpFee 3000, activeLiquidity 214642643501894784736073,
totalFee 20000, lpFee 3000, protocolFee 4000, creatorFee 13000, effectiveTotalFee 19949, buyFee 20000, buyEffectiveTotalFee 19949,
coreProtocolFeeZeroForOne 0, coreProtocolFeeOneForZero 0, pendingCreator 73761762805452390715, tab 0,
harvestableQuote 5099225407601133688, harvestableToken 105892461558287577044414, pendingProtocol 22695927017062273725,
graduationProgressBps 10000, lpLineProgressBps 10000, lpLineHeldSeconds 600, lpLineHoldSeconds 600
```

**`seedPreview(factory, 0, supply)`:**

| supply | startTick | tickLower | tickUpper | liquidity |
| --- | --- | --- | --- | --- |
| 0 | 169800 | -887200 | 169800 | 205600513195795932137885 |
| 1e33 (1e15 tokens) | 308000 | -887200 | 308000 | 205210398223577069952899056 |

### 1.6 LaunchHook and LaunchToken: pool key and the anti-snipe reads

```js
const HOOK_ABI = [
  'function poolKey(bytes32 poolId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))', // 0xca266dfe
  // 0x0885f732 — PoolConfig (docs 1538): earlyBuyFeeUntil is the window's end, a Unix second (docs 1014)
  'function poolConfig(bytes32 poolId) view returns ((uint24 totalFeePips, uint24 lpFeePips, uint24 protocolFeePips, bool exists, bool quoteIsCurrency0, bool liquiditySealed, bool seeded, bool feeLocked, uint40 earlyBuyFeeUntil, int24 graduationTick, int24 lpLineTick, uint8 stage, uint32 lpCrossedAt, uint16 lpHeldSeconds, uint24 totalFeeMinPips, uint24 totalFeeMaxPips, address liquidityPolicy, int24 seedTickLower, int24 seedTickUpper, uint24 earlyBuyFeeStartPips, uint32 earlyBuyFeeWindow, uint128 seedLiquidity, address recipient))',
  'function currentBuyFeeRate(bytes32 poolId) view returns (uint256)',      // 0x3e75c024  pips, what a buy pays this second
  'function currentFeeRate(bytes32 poolId, address) view returns (uint256)', // 0xa795c647  the total; 2nd arg ignored (docs 1436)
  // topic0 0xcd27852bdca5ce46258d044f959c866a6e83b86a69fbab27469e232153b25e8a — its block time is the window's t0
  'event PoolRegistered(bytes32 indexed poolId, address indexed recipient, (address recipient, address quote, uint24 totalFeePips, uint24 totalFeeMinPips, uint24 protocolFeePips, uint24 lpFeePips, bool feeLocked, uint24 earlyBuyFeeStartPips, uint32 earlyBuyFeeWindow, address liquidityPolicy, bool liquiditySealed, uint24 graduationTicks, uint24 lpLineTicks) registration)',
  'error PartialFillRejected()', // 0xa1b44d46
  'error UnknownPool()',         // 0xf7139e33
  'error InvalidPoolKey()',      // 0xc256622b
];
const TOKEN_TAX_ABI = [
  'function buyTaxRate() view returns (uint256)',    // 0x691f224f  bps rounded up, a buy's rate now (higher inside a window)
  'function sellTaxRate() view returns (uint256)',   // 0x24024efd  bps, a sale's (= the pool's total fee)
  'function taxBps() view returns (uint24)',         // 0x3eacd2f8  same as sellTaxRate
  'function taxRatePips() view returns (uint256)',   // 0x10f5c407  the total, exact pips
  'function poolId() view returns (bytes32)',        // 0x3e0dc34e
  'function creator() view returns (address)',       // 0x02d05d3f
  'function launchBlock() view returns (uint256)',   // 0xd00efb2f  HyperEVM's block number, NOT Elysium's (docs 1413)
];
```

**Where each anti-snipe value lives.** The task's "Hook reads" sit on three different contracts:

| Read | Contract | Notes |
| --- | --- | --- |
| `buyFeeSchedule` | **LaunchLens**, `(hook, poolId)` | the whole schedule in one read |
| `buyEffectiveTotalFee` | no function; a **field** of LaunchLens `tokenView` / `poolView` | the all-in figure to price a buy from (docs 558, 1018, 1525) |
| `currentBuyFeeRate` | **LaunchHook** | pips |
| `buyTaxRate`, `sellTaxRate` | **LaunchToken** | bps |

`FirstBuySlippage` is the **factory's** error, not the hook's (§1.2).

**Live values.**

On LiquidV, a 2% pool with no window:

| Read | Value |
| --- | --- |
| `buyFeeSchedule` | `(0, 0, 0, 0, 0)` |
| `currentBuyFeeRate` | `20000` |
| `currentFeeRate` | `20000` |
| `buyTaxRate` | `200` |
| `sellTaxRate` | `200` |
| `taxBps` | `200` |
| `taxRatePips` | `20000` |
| `feeBreakdown` | `(20000, 3000, 4000, 13000, 19949)` |

On `0x0b5c0f89bf9409ea7304ab60f34966f65b53b824`, a MONTRA 1% pool with a 30 s window, long over:

| Read | Value |
| --- | --- |
| `buyFeeSchedule` | `startPips 990000, endPips 10000, startsAt 1795790158, endsAt 1795790188, nowPips 10000` |
| `poolConfig.earlyBuyFeeUntil` | `1795790188`, equal to `endsAt` |
| `poolConfig.earlyBuyFeeWindow` | `30` |
| `poolConfig.earlyBuyFeeStartPips` | `990000` |

The trading research holds this pool's in-window time series (`t2b_allowance_antisnipe.json`): 9900 bps at 0 s, falling to 100 bps.

**Window rules:**

- **Before launch,** the window's end is `launchBlock.timestamp + row.earlyBuyFeeWindow`.
- **After launch,** it is `poolConfig(poolId).earlyBuyFeeUntil`, which equals `buyFeeSchedule.endsAt`.
- **It is over** once the latest block's `timestamp ≥ earlyBuyFeeUntil` (docs 1022). Use the chain's clock, never the wall clock.
- **The rate in a window:** B = S − ⌊(S − T)·(t − t₀)/W⌋ (docs 1434).

### 1.7 QuoteRegistry

```js
const QUOTE_REGISTRY_ABI = [
  'function count() view returns (uint256)',                         // 0x06661abd
  'function at(uint256 index) view returns (address)',               // 0xe0886f90
  'function get(address asset) view returns ((bool enabled, bool exists, uint8 decimals, int24 defaultTickSpacing, string symbol) q)', // 0xc2bc2efc
  'function isEnabled(address asset) view returns (bool)',           // 0x9015d371
  'event QuoteRegistered(address indexed asset, uint8 decimals, int24 defaultTickSpacing, string symbol)', // 0x8ab4d86efb42a055ecd0e9dc9627d0bbe1a501fa78503847dc13c4756610cf89
  'event QuoteEnabled(address indexed asset, bool enabled)',         // 0x3bbea94c5c233872dc08d0b2f80bdf4795ee4223dfa6c62f24cdf8f67ec351ad
  'error UnknownAsset(address asset)',                               // 0xad61e2ba
];
```

**Listing the enabled quotes:**

1. Read `n = count()`.
2. For `i` in `0..n−1`, read `asset = at(i)`, then `get(asset)`, and keep the entries with `.enabled`. `isEnabled(asset)` gives the same boolean.
3. Native HYPE is index 0, address `0x0000000000000000000000000000000000000000`.

`get()` returns `decimals` and `symbol`, and for every ERC-20 they matched the token's own `decimals()` / `symbol()` (f02). The result is in §3.4.

### 1.8 ERC-20 (launch tokens and quotes)

The selectors are identical to LaunchToken's ABI entries (checked in f01).

```js
const ERC20_ABI = [
  'function balanceOf(address account) view returns (uint256)',            // 0x70a08231
  'function allowance(address owner, address spender) view returns (uint256)', // 0xdd62ed3e
  'function approve(address spender, uint256 value) returns (bool)',       // 0x095ea7b3
  'function transfer(address to, uint256 value) returns (bool)',           // 0xa9059cbb
  'function decimals() view returns (uint8)',                              // 0x313ce567
  'function symbol() view returns (string)',                               // 0x95d89b41
  'function name() view returns (string)',                                 // 0x06fdde03
  'event Transfer(address indexed from, address indexed to, uint256 value)',  // 0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef
  'event Approval(address indexed owner, address indexed spender, uint256 value)', // 0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925
  'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)', // 0xfb8f41b2
  'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',      // 0xe450d38c
];
```

`Error(string)` is `0x08c379a0` and `Panic(uint256)` is `0x4e487b71`. ethers' `Interface.getError` knows both without an ABI entry (`abi/interface.js`, `BuiltinErrors`, lines 181-202).

---

## 2. Address prediction, exactly

Every address below is known before sending, and none depends on a nonce.

### 2.1 Token: CREATE2 of an EIP-1167 clone

- **deployer** = the factory proxy, `registry.get("factory")`, today `0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15`. It is the proxy, not the implementation.
- **salt'** = `keccak256(abi.encode(address sender, bytes32 salt))`. `sender` is `msg.sender` as the factory sees it, and `salt` is `LaunchParams.salt` (docs 1389, 1400).
- **initCode** is the EIP-1167 creation code:

  ```
  0x3d602d80600a3d3981f3363d3d373d3d3d363d73 ‖ <tokenMaster, 20 bytes, no 0x> ‖ 5af43d82803e903d91602b57fd5bf3
  ```

  - With today's master: `0x3d602d80600a3d3981f3363d3d373d3d3d363d7310b0292fb853966d3039d80bbef98b1a9507f55f5af43d82803e903d91602b57fd5bf3`.
  - `keccak256(initCode)` = `0xa292663c1b83866e73d0866c81542abdd333f6ef7f4dabf8e1d2aa2da6681833`.
- **token** = `ethers.getCreate2Address(factory, salt', keccak256(initCode))`.
- **tokenMaster** comes from `getModuleSet(row.moduleSetId).tokenMaster`, with `row = getConfig(configId)`. Today every row has `moduleSetId 0`, and `configId` affects the address only through its module set: the same sender and salt predict the same address on rows 1 and 25 (s02).
- **Runtime check.** After launch, `eth_getCode(token)` equals the 45-byte clone runtime `0x363d3d373d3d3d363d73 ‖ tokenMaster ‖ 5af43d82803e903d91602b57fd5bf3`. LiquidV's equals it exactly (f03).
- **The on-chain view** `predictTokenAddress(sender, salt, configId)` returns the same address. Use it as a cross-check, not as the source.

### 2.2 poolId

```
key    = { currency0: lower(token, quote), currency1: higher(token, quote),   // compare as uint160; native HYPE = 0x0 is always currency0
           fee: 0x800000 (8388608, dynamic), tickSpacing: row.tickSpacing (200), hooks: getModuleSet(row.moduleSetId).hook }
poolId = keccak256(abi.encode(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))
quoteIsCurrency0 = (key.currency0 == quote)
```

Docs 459-468. It matched 40 of 40 real launches (`trading/out/t6_poolid_check.txt`) and all 8 vectors below.

### 2.3 Splitter (fee-route split only)

```
splitter = CREATE2(deployer = factory proxy, salt = poolId (raw bytes32), keccak256(EIP-1167 initCode(splitterMaster)))
```

- `splitterMaster` is `getModuleSet(row.moduleSetId).splitterMaster`, today `0x02590b55416E03FE7a3413b4e8A6BbD7E9326A6B`. Its initCode hash is `0xf6f49a9687901728e4faddc30daf49bac172a2e04624b0146b6d35d5440e7245`.
- The view `predictSplitterAddress(configId, poolId)` returns the same address.
- The docs do not state this salt. It was established empirically on HUNG (s02 tried `poolId`, `keccak(poolId)` and `keccak(abi.encode(poolId))`, and only the raw `poolId` matched), and it holds on every split vector below.
- After launch the splitter is also `TokenLaunched.feeRecipient` and `FeeSplitterDeployed.splitter`.

### 2.4 The code (pasteable; this exact code produced the PASS lines below)

From `facts/scripts/f06_offline.js` (offline, ethers 6.17.0):

```js
const { ethers } = require('ethers');
const coder = ethers.AbiCoder.defaultAbiCoder();
const cloneInitCode = (master) => '0x3d602d80600a3d3981f3363d3d373d3d3d363d73' + master.slice(2).toLowerCase() + '5af43d82803e903d91602b57fd5bf3';
function predictToken({ factory, tokenMaster, sender, salt }) {
  const innerSalt = ethers.keccak256(coder.encode(['address', 'bytes32'], [sender, salt]));
  return ethers.getCreate2Address(factory, innerSalt, ethers.keccak256(cloneInitCode(tokenMaster)));
}
function poolIdOf({ token, quote, tickSpacing = 200, hook }) {
  const [c0, c1] = BigInt(token) < BigInt(quote) ? [token, quote] : [quote, token];
  return ethers.keccak256(coder.encode(['address', 'address', 'uint24', 'int24', 'address'], [c0, c1, 0x800000, tickSpacing, hook]));
}
const predictSplitter = ({ factory, splitterMaster, poolId }) =>
  ethers.getCreate2Address(factory, poolId, ethers.keccak256(cloneInitCode(splitterMaster)));
```

Output (`facts/out/f06_offline.txt`):

```
PASS LiquidV 0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D 0xf8fd4b7062bba1c01d8d981e982cc80a8598a787280ce0c4ef08fee659a5217a
PASS direct row-1 launch 0x52f3ac13 0x24Ef34bFe2E90ED5a4f123ad2304a5c718611f34 0x73c7977fa65c2a967ebb548b5b2f68353e1a1dc1416532e143dc46d5c5ae9c3d
PASS direct split 0x78381b02 0x8fE69bb307Aba3aa09358cf9742DE2A99177dbf7 0x3343a48516465f22ab32e7ae27eb60b24d576a98341ca41d21df9a7fe0dd73a5 0xEf47C1A48c885FdB881cbB7a7CfB5c9b44a4855E
PASS HUNG (wNVDAx row 81) 0xec8A718F0bC06C25B92082F7bA595931E0D579Dc 0x33f724fd9727a72d72c2777a17577874e02fa4a6207f88177bedad3c207cc28a 0xC3f8F7203a5d4730584d80fd41636DC8Aa5f719B
PASS sim KNTQ row 40 (quote = currency1) 0x55949DF23e3e96E05C4Ee5D626a1273A8CFB1C43 0xa795de0195e789cf98cc42313e14fea90395c4e3d6b666b0b0e979c9ed3d54fc
```

### 2.5 Test vectors

**Shared inputs.** Every vector uses:

- factory `0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15`;
- tokenMaster `0x10B0292Fb853966d3039D80BbEF98B1A9507F55F`;
- splitterMaster `0x02590b55416E03FE7a3413b4e8A6BbD7E9326A6B`;
- hook `0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC`;
- fee `0x800000`, tickSpacing `200`.

**How they were checked.** `facts/scripts/f03_vectors.js` recomputed each one offline and compared it with:

- the expected value;
- `predictTokenAddress` / `predictSplitterAddress` (eth_call);
- for real launches, the receipt's `TokenLaunched` (token, poolId, feeRecipient) and `PoolManager.Initialize` id.

Every comparison was true (`facts/out/f03_vectors.json`). The real launches' salts were recovered by decoding their transaction input with `decodeFunctionData('launch', …)`.

**V1: LiquidV.** A real launch, sent as an EIP-7702 bundle.

| | |
| --- | --- |
| launch tx | `0x0ec01ab6d7c86da5b1e4c06dd3556ff9e1a5ea46f57016f6ad587c172f728ab8`, block 3,723,601 |
| tx shape | **type 4**, `from` = `to` = `0xdde7f58e17e0b3b55a7493d9eb89d608fcef134d` (a self-call into its delegate), selector `0x93535f40`, 3,876 bytes. Not a direct factory call. |
| **CREATE2 sender** | `0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D`, the delegated EOA itself. Its delegate code runs at the EOA's address, so the factory's `msg.sender` is the EOA. It is also `TokenLaunched.creator`. (For the console's own launches, a direct type-2 from the dev wallet, the sender is simply `tx.from`.) |
| salt | `0x7df2d03a299f46c9ea608d78eb2b33fdd975d60fad7e4c0b0e752602c9fdd2e3` |
| configId | 1 (HYPE 2%, no window) |
| quote | `0x0000000000000000000000000000000000000000` |
| salt' | `0x129b77d33ed67e67414e11b1f6a1892ad4822d6f3cb1290daa5cea5746fb9c17` |
| **token** | `0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D` |
| key | currency0 `0x0000000000000000000000000000000000000000`, currency1 `0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D`, quoteIsCurrency0 true |
| **poolId** | `0xf8fd4b7062bba1c01d8d981e982cc80a8598a787280ce0c4ef08fee659a5217a` |
| TokenLaunched | feeRecipient = creator, feeLocked false, firstBuyIn `1000000000000000000`, firstBuyOut `22658136496415342153969662` |

**V2: a real direct launch.** HYPE row 1, with a 0.4 HYPE first buy, sent by Montra's site.

| | |
| --- | --- |
| launch tx | `0x52f3ac139a91d6080603828daa1e00e19a6a7065017ed9a5ea556ee06db560b2`, block 11,636,016, type 2, to the factory, 1,628 bytes |
| calldata suffix | 24 bytes: `0x6d6f6e747261060080218021802180218021802180218021` (ERC-8021 "montra") |
| sender | `0x39B85965F8087576F7348B94de187Fb826af4705` |
| salt | `0x4d8d8e671566f561929af82a7a12150f237a8d33d310bfd54f2d8e3e88c10c97` |
| configId / supply | 1 / `1000000000000000000000000000` (the site sends 1e27 explicitly, not 0) |
| value / firstBuyAmount / firstBuyMinOut | `400000000000000000` / `400000000000000000` / `9096284972473873834652467` |
| salt' | `0x3553422a9659cc718e981f4237043b3fe062a245510b012c0a57b0cbf723a7a5` |
| **token** | `0x24Ef34bFe2E90ED5a4f123ad2304a5c718611f34` |
| **poolId** | `0x73c7977fa65c2a967ebb548b5b2f68353e1a1dc1416532e143dc46d5c5ae9c3d` |
| TokenLaunched | firstBuyOut `9188166638879461225099099` (minOut / out = 0.98999…) |

**V3: a real direct split launch.** HYPE row 2.

| | |
| --- | --- |
| launch tx | `0x78381b0297a312c8f2a9f4762c7fbd1ad8ee746c13727f7b46a385bb54382e80`, block 11,632,785, type 2 |
| sender | `0x7FefdDF922aE93aaC2D2855CfDC1D92Ecfd21668` |
| salt | `0xc29f7101e01825af81e9ccbeaec3ad1d7efde78323af2c80425290a2e982016a` |
| configId | 2 |
| route | `[0x0000000000000000000000000000000000000001, 0x7FefdDF922aE93aaC2D2855CfDC1D92Ecfd21668]` / `[5000, 5000]` |
| salt' | `0xcfed241d3e0a702037608dad0b5eb569c16cc8e91c7253ba6b552601eaed331c` |
| **token** | `0x8fE69bb307Aba3aa09358cf9742DE2A99177dbf7` |
| **poolId** | `0x3343a48516465f22ab32e7ae27eb60b24d576a98341ca41d21df9a7fe0dd73a5` |
| **splitter** | `0xEf47C1A48c885FdB881cbB7a7CfB5c9b44a4855E` (= `TokenLaunched.feeRecipient`, feeLocked true) |

**V4: HUNG.** A real split launch on an ERC-20 quote, wNVDAx row 81.

| | |
| --- | --- |
| launch tx | `0x937b06217ebc532751575dfd8075f4bbccfd19de322c00a27cf8f226f141069c`, block 4,963,670, type 2, direct, 1,564 bytes (with the 24-byte "montra" suffix) |
| sender | `0xC8abCbC51d2A09A99Db105a9b073608e35aB1c9c` |
| salt | `0x424be4a1abd7a414f08967c433e4b560bbefaeee71ebbf96b9771599ad602811` |
| configId | 81 |
| quote | wNVDAx `0x11265018bF2d5a99fb71EFaE73aD670203C1dF44` |
| route | `[0x…01 (HOLDERS), 0xC8abCbC51d2A09A99Db105a9b073608e35aB1c9c]` / `[5000, 5000]` |
| salt' | `0x60c7d2e11b531573f927bb48e70a989283f107e3ab2362725f8296f81b8e82dc` |
| **token** | `0xec8A718F0bC06C25B92082F7bA595931E0D579Dc` |
| key | currency0 = wNVDAx `0x11265018…dF44` (lower), currency1 = HUNG; quoteIsCurrency0 **true** |
| **poolId** | `0x33f724fd9727a72d72c2777a17577874e02fa4a6207f88177bedad3c207cc28a` |
| **splitter** | `0xC3f8F7203a5d4730584d80fd41636DC8Aa5f719B` |

**V5-V8: simulated launches** (s04 at block about 11,639,009; re-derived offline in f03, and `predictTokenAddress` re-checked today).

| | V5 MONTRA row 366 | V6 KNTQ row 40 | V7 split, row 0 | V8 creator, row 0 |
| --- | --- | --- | --- | --- |
| sender | `0x281e57CdAB271De434aed2100cb125F5df1018db` | `0xACD0c9a9032EB2218D002788c31B9D2A6c7B4ADd` | `0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D` | `0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D` |
| salt | `ethers.id('sim-erc20-MONTRA')` = `0xdc7a2638104f0007ad1c0c4c3f5548c239465b6f91822b87d75629b936eddd21` | `ethers.id('sim-erc20-KNTQ')` = `0xbacd3fa4a4b9ee40310a9fe74ece69650d043b2e895e6bcdd812ac209ad11412` | `ethers.id('sim-c')` = `0x7253902fe989e1e5cbeb36b8cb0cff69e03d6c224f657b6dd19516f9435f3e07` | `ethers.id('sim-a')` = `0x0236d0b94741285817efea27e93c83ec5d04e8b3e91465ce9f61e8bf44ab1c38` |
| quote | MONTRA `0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327` | KNTQ `0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0` | `0x0` | `0x0` |
| token | `0x7Bf1c00968F67e5f44f859f59C3309b9BEA175DF` | `0x55949DF23e3e96E05C4Ee5D626a1273A8CFB1C43` | `0xe5315e51Fe570b4cFAA835A046531caF5D9811f2` | `0xe662b67bEFdeDc64af01E3AFd24BaDA9d593071D` |
| currency0 / quoteIsCurrency0 | MONTRA / **true** | token / **false** (KNTQ is currency1) | `0x0` / true | `0x0` / true |
| poolId | `0xa7d34691083996916c9ad637e1306d6045ce338ecc6022351dc7e5f97586364d` | `0xa795de0195e789cf98cc42313e14fea90395c4e3d6b666b0b0e979c9ed3d54fc` | `0x47fa31dbe077e1de996db9355aca11ac44d7b63f5cb3edf9036b32cf2bebf286` | `0x5a82b04ec0f054bd4aaf2003680f3b1e04d1d591fe79b3b61935984b01ed2b24` |
| splitter | — | — | `0x5Fd893c903d9094eaF72E61C72099BeEc228b64d` (route `[0x…01, 0xb0b0000000000000000000000000000000000b07]` / `[8000, 2000]`) | — |

V6 is the vector to use for the currency-order test: there the quote is `currency1`, so `quoteIsCurrency0 = false` and a buy has `zeroForOne = false`.

---

## 3. The launch menu (rows)

### 3.1 Reading it

```js
const count = await factory.configCount();                 // 406 today
for (let id = 0n; id < count; id++) {
  const row = await factory.getConfig(id);                  // LaunchConfig (ethers Result; ints are bigint)
  if (!row.exists || !row.enabled) continue;
  const mods = await factory.getModuleSet(row.moduleSetId); // { hook, tokenMaster, splitterMaster, exists }
  // key the menu by (quote, totalFeePips, earlyBuyFeeStartPips, earlyBuyFeeWindow)
}
```

- **Batching.** The 406 reads fit in 21 JSON-RPC batches of 20, about 812 read weight (an `eth_call` weighs 2, docs 2190).
- **Out-of-range ids.** `getConfig(406)` reverts `InvalidConfigId()` `0x0de68793`.
- **The hook comes from the row** (`getModuleSet(row.moduleSetId).hook`), not from the newest entry of `hooks()` (docs 827).

### 3.2 Which fields identify a row

| Field | Meaning |
| --- | --- |
| `quote` | the quote asset; `0x0000000000000000000000000000000000000000` is native HYPE |
| `totalFeePips` | the tier: 10000 = 1%, 20000 = 2%, 30000 = 3%, 50000 = 5%, 100000 = 10% |
| `earlyBuyFeeStartPips`, `earlyBuyFeeWindow` | the anti-snipe window: `(0, 0)` means none; otherwise `990000` (99%) falling over 5, 10, 30, 60, 300, 900 or 1800 s |
| `enabled` | launches may use it (rows are published off, then switched on; docs 1606) |
| `exists` | published |

**Tiers in pips** (total / floor / protocol / LP, docs 1430):

| Tier | total | floor (`totalFeeMinPips`) | protocol | LP |
| --- | --- | --- | --- | --- |
| 1% | 10000 | 10000 | 4000 | 1000 |
| 2% | 20000 | 11000 | 4000 | 3000 |
| 3% | 30000 | 13000 | 4000 | 5000 |
| 5% | 50000 | 18000 | 4000 | 10000 |
| 10% | 100000 | 18000 | 4000 | 10000 |

**Fields that are the same on every row today** (s01):

- `moduleSetId` 0, `baseSupply` 1e27, `tickSpacing` 200;
- `graduationTicks` 28200, `lpLineTicks` 49600 (row 80 alone has 0/0);
- `liquidityPolicy` 0x0, `liquiditySealed` false;
- `streamDuration` 3600, `pushBountyBps` 25, `pushFloor` 0.

`startTick` varies by quote: HYPE 169800, KNTQ 116400, wNVDAx 177400, wSPYx 192000, wQQQx 191000, EQSPCX 405400, EQTSLA 415600, xyz:NVDA3L 123000, xyz:ANT3L 124200, EQANT 401400, MONTRA 72400.

**Duplicate keys.** Among the 405 enabled rows of s01, no two share the key `(quote, totalFeePips, earlyBuyFeeStartPips, earlyBuyFeeWindow)`. The console should still refuse to start if a re-read ever finds a duplicate.

### 3.3 Real rows

Read live today (`facts/out/f02_live.json`). Every row listed has `moduleSetId 0`, `baseSupply 1000000000000000000000000000`, `tickSpacing 200`, `exists true`.

| id | quote | totalFeePips | floor | protocol | lp | earlyBuyFeeStartPips | earlyBuyFeeWindow | startTick | enabled |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **0** | HYPE `0x0` | 10000 (1%) | 10000 | 4000 | 1000 | 0 | 0 (none) | 169800 | true |
| **1** | HYPE | 20000 (2%) | 11000 | 4000 | 3000 | 0 | 0 (none) | 169800 | true |
| 2 | HYPE | 30000 (3%) | 13000 | 4000 | 5000 | 0 | 0 | 169800 | true |
| 3 | HYPE | 50000 (5%) | 18000 | 4000 | 10000 | 0 | 0 | 169800 | true |
| 4 | HYPE | 100000 (10%) | 18000 | 4000 | 10000 | 0 | 0 | 169800 | true |
| **5** | HYPE | 10000 (1%) | 10000 | 4000 | 1000 | 990000 | **5** | 169800 | true |
| 6 | HYPE | 20000 (2%) | 11000 | 4000 | 3000 | 990000 | 5 | 169800 | true |
| 10 | HYPE | 10000 | 10000 | 4000 | 1000 | 990000 | 10 | 169800 | true |
| 25 | HYPE | 10000 | 10000 | 4000 | 1000 | 990000 | 300 | 169800 | true |
| 35 | HYPE | 10000 | 10000 | 4000 | 1000 | 990000 | 1800 | 169800 | true |
| 40 | KNTQ | 10000 | 10000 | 4000 | 1000 | 0 | 0 | 116400 | true |
| 80 | KNTQ | 10000 | 10000 | 4000 | **6000** | 990000 | 300 | 116400 | **false** (graduationTicks 0, lpLineTicks 0) |
| 81 | wNVDAx | 10000 | 10000 | 4000 | 1000 | 0 | 0 | 177400 | true |
| 111 | wNVDAx | 10000 | 10000 | 4000 | 1000 | 990000 | 5 | 177400 | true |
| 366 | MONTRA | 10000 | 10000 | 4000 | 1000 | 0 | 0 | 72400 | true |
| 405 | MONTRA | 100000 | 18000 | 4000 | 10000 | 990000 | 1800 | 72400 | true |

Row 0's full struct, as ethers decodes it:

```
{ moduleSetId 0n, quote 0x0000000000000000000000000000000000000000, baseSupply 1000000000000000000000000000n, tickSpacing 200n, startTick 169800n,
  graduationTicks 28200n, lpLineTicks 49600n, totalFeePips 10000n, totalFeeMinPips 10000n, protocolFeePips 4000n, lpFeePips 1000n,
  earlyBuyFeeStartPips 0n, earlyBuyFeeWindow 0n, liquidityPolicy 0x0000000000000000000000000000000000000000, liquiditySealed false,
  streamDuration 3600n, pushBountyBps 25n, pushFloor 0n, enabled true, exists true }
```

Its raw `eth_call` return (20 words) is in `facts/out/f02_live.json` as `rawGetConfig0`, and can be used as a fake-RPC fixture.

**HYPE row ids** (s01; the same layout today):

| Tier | none | 5 s | 10 s | 30 s | 60 s | 300 s | 900 s | 1800 s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1% | 0 | 5 | 10 | 15 | 20 | 25 | 30 | 35 |
| 2% | 1 | 6 | 11 | 16 | 21 | 26 | 31 | 36 |
| 3% | 2 | 7 | 12 | 17 | 22 | 27 | 32 | 37 |
| 5% | 3 | 8 | 13 | 18 | 23 | 28 | 33 | 38 |
| 10% | 4 | 9 | 14 | 19 | 24 | 29 | 34 | 39 |

**Other quotes are not on a grid.** wNVDAx 1% is 81, but its window rows start at 111; MONTRA 1% is 366. Never compute an id; look it up from the menu.

### 3.4 Enabled quotes

`QuoteRegistry.count()` is 11 and all 11 are enabled. `get()` equals the token's own `decimals()` / `symbol()`, and `defaultTickSpacing` is 200 for all.

| index | address | symbol | decimals |
| --- | --- | --- | --- |
| 0 | `0x0000000000000000000000000000000000000000` | HYPE (native) | 18 |
| 1 | `0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0` | KNTQ | 18 |
| 2 | `0x11265018bF2d5a99fb71EFaE73aD670203C1dF44` | wNVDAx | 18 |
| 3 | `0x437c847644ff22Cbcf0eA56896aA25504Aad93b4` | wSPYx | 18 |
| 4 | `0x9039Ebd84eE2a0e198EB265E692390762995872C` | wQQQx | 18 |
| 5 | `0x8264c91CedFE6CC078116083d5a3e198c16B1898` | EQSPCX | **8** |
| 6 | `0x7559191F12413d122493Fe43dE6d0B4544C6579F` | EQTSLA | **8** |
| 7 | `0xC4be5f25DFaA81ed188dB01fEE37e2ED4163C8D5` | xyz:NVDA3L | 18 |
| 8 | `0xC03449cd7633B2fBE33C3b9Ab49E7420F32b0B83` | xyz:ANT3L | 18 |
| 9 | `0x529F5B123D6782f0A09f59587Bc87D86aDC65652` | EQANT | **8** |
| 10 | `0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327` | MONTRA (= registry `montra`) | 18 |

`firstBuyAmount` and trade amounts are in the quote's base units, so an 8-decimal quote's "1" is `100000000`.

---

## 4. Calldata recipes

All builders are in `facts/scripts/recipes.js` (pure, no network). Its fragment strings are the ones in §1, and an offline check found 0 selector mismatches against `abis.json`. Every recipe was simulated with `eth_call` and `eth_estimateGas` from real funded EOAs:

- f04 at block 11,663,724, base fee 0.5001 gwei;
- f05 at block 11,664,513.

The results are in `facts/out/f04_recipes_sim.json` and `f05_erc20_buy.json`.

### 4.1 Shared builders

```js
const HOLDERS = '0x0000000000000000000000000000000000000001';
const ZERO_PERMIT = { deadline: 0n, v: 0, r: ethers.ZeroHash, s: ethers.ZeroHash };
const factoryIf = new ethers.Interface(FACTORY_ABI), routerIf = new ethers.Interface(ROUTER_ABI), erc20If = new ethers.Interface(ERC20_ABI);

function launchParams({ name, symbol, metadataURI, logo, description, socials = {}, configId, supply = 0n, salt, route, firstBuyAmount = 0n, firstBuyMinOut = 0n }) {
  return {
    name, symbol, metadataURI,
    profile: { logo, description, socials: { telegram: socials.telegram ?? '', twitter: socials.twitter ?? '', discord: socials.discord ?? '', website: socials.website ?? '', extra: '' } },
    configId: BigInt(configId), supply: BigInt(supply), salt,
    feeRecipients: route.feeRecipients, feeShares: route.feeShares,
    firstBuyAmount: BigInt(firstBuyAmount), firstBuyMinOut: BigInt(firstBuyMinOut),
    permit: ZERO_PERMIT,
  };
}
// value: HYPE row (row.quote == 0x0) = launchFee + firstBuyAmount; ERC-20 row = launchFee only (docs 841, 864, 1399)
const launchValue = (row, launchFee, firstBuyAmount) => (row.quote === ethers.ZeroAddress ? launchFee + BigInt(firstBuyAmount) : launchFee);
const launchTx = (factory, p, value) => ({ to: factory, data: factoryIf.encodeFunctionData('launch', [p]), value });
```

**`supply`.** Pass `0n` for the row's 1e9 tokens, or `wholeTokens * 10n**18n` with whole tokens between 1e9 and 1e15. The site sends `1000000000000000000000000000n` explicitly (V2-V4), and both give the same token.

**`salt`.** Use `ethers.hexlify(ethers.randomBytes(32))`, persisted before signing. The site uses `crypto.getRandomValues(new Uint8Array(32))` (`1w4sax8ues3k7.js`, function `I`).

### 4.2 HYPE-row launch without a first buy

```js
const p = launchParams({ ...meta, configId: 0, salt, route: feeRoute.creator() });
const tx = launchTx(factory, p, launchValue(row, launchFee, 0n));   // value = launchFee (0 today)
// simulate: eth_call {from: dev, to, data, value} → decodeFunctionResult('launch') → { token, poolId } == predictions
```

**Simulated** from `0xdDe7…134D` at row 0:

| Item | Value |
| --- | --- |
| returned token | `0x588e2dAEFE238E26f334AA611A62B0a10c5d9377`, equal to `predictTokenAddress` |
| returned poolId | equal to the local derivation |
| gas | 1,048,648 |
| calldata | 1,540 bytes |

### 4.3 HYPE-row launch with a first buy, quoted by the `FirstBuySlippage` trick

```js
// 1) quote: same params with firstBuyMinOut = MaxUint256 → the launch reverts FirstBuySlippage(received, minimum)
const q = launchParams({ ...meta, configId, salt, route, firstBuyAmount: a, firstBuyMinOut: ethers.MaxUint256 });
let received;
try { await provider.call({ from: dev, ...launchTx(factory, q, launchValue(row, launchFee, a)) }); throw new Error('expected FirstBuySlippage'); }
catch (e) {
  const d = errorsIf.parseError(e.data);                   // e.code === 'CALL_EXCEPTION', e.data = revert bytes
  if (!d || d.name !== 'FirstBuySlippage') throw e;
  received = d.args.received;                               // bigint
}
// 2) the real launch
const minOut = received * 99n / 100n;
const p = launchParams({ ...meta, configId, salt, route, firstBuyAmount: a, firstBuyMinOut: minOut });
const tx = launchTx(factory, p, launchFee + a);              // HYPE row: value = fee + first buy, exactly
```

**Observed:**

- **The revert.** The raw JSON-RPC error for 1 HYPE on row 0 was `{"code":3,"message":"execution reverted","data":"0xccaf07eb00000000000000000000000000000000000000000012ede2e4b251473bf5e284ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"}`.
- **The quote.** `received` = `22884051052987442311586436`, the same as s04 two hours earlier, so the first-buy output is deterministic. The 99% minimum is `minOut` = `22655210542457567888470571`.
- **The launch** with that `minOut` returned token `0x8415F0E8a06c4aa17c9683DEFDB1774b4510dDCc` (match), at **1,185,902 gas**.
- **The wrong-value check.** Value = fee + buy + 1 wei reverts `IncorrectValue()` `0xd2ade556`.

The same rule plans follow-on wallet buys before the launch, on a row with no window. Wallet k's tokens are `firstBuyOut(a + S_k) − firstBuyOut(a + S_{k−1})`, each value quoted by the trick above with the cumulative amount. On 3 live pools this matched `quoteExactIn` to within 0, 0 and 1 wei (s08).

### 4.4 ERC-20-row launch (value = fee only; the factory pulls the first buy)

```js
// before: if (await quoteToken.allowance(dev, factory)) < a → send approve(factory, a) and wait for its receipt (Approvals lane, docs 2212)
const approve = { to: row.quote, data: erc20If.encodeFunctionData('approve', [factory, a]), value: 0n };
const p = launchParams({ ...meta, configId: 366, salt, route, firstBuyAmount: a, firstBuyMinOut: received * 99n / 100n });
const tx = launchTx(factory, p, launchValue(row, launchFee, a));   // = launchFee only; even +1 wei → IncorrectValue
```

**Simulated** from the MONTRA holder `0x281e57CdAB271De434aed2100cb125F5df1018db`, which has a 26 MONTRA allowance to the factory:

| Item | Value |
| --- | --- |
| first buy | 1 MONTRA (`1000000000000000000`) |
| `FirstBuySlippage` quote | `1379651636031867135992` tokens |
| `minOut` | `1365855119671548464632` |
| result | token `0x88ed637E45b138D195e969d99197B23c15982AdA` (match), 1,257,823 gas |

- Value = fee + 1 wei reverts `IncorrectValue()`.
- With no allowance, the quote's own error comes back. For wNVDAx and KNTQ that is `Error("ERC20: insufficient allowance")` (s04).

### 4.5 Fee routes, the four shapes

```js
const feeRoute = {
  creator: () => ({ feeRecipients: [], feeShares: [] }),                                         // msg.sender gets the stream
  single:  (x) => ({ feeRecipients: [ethers.getAddress(x)], feeShares: [10000] }),               // exactly 10000, or InvalidFeeRoute
  holders: () => ({ feeRecipients: [HOLDERS], feeShares: [10000] }),                             // the token itself; feeLocked from birth
  split:   (slots) => ({ feeRecipients: slots.map((s) => ethers.getAddress(s.address)), feeShares: slots.map((s) => s.bps) }), // 2-4, each > 0, sum 10000, no duplicates; HOLDERS may be a slot
};
```

**Simulated (f04, row 0, no first buy):**

| Route | Result | Gas | Calldata |
| --- | --- | --- | --- |
| `[]` / `[]` | OK | 1,048,648 | 1,540 B |
| `[0xb0b0…0b07]` / `[10000]` | OK | 1,061,776 | 1,604 B |
| `[0x…01]` / `[10000]` | OK | 1,049,432 | 1,604 B |
| `[0x…01, 0xb0b0…0b07]` / `[8000, 2000]` | OK, `predictSplitterAddress` = `0xa7423cd15A9aa3a7111f78763B9295d252417d01` | 1,304,045 | 1,668 B |
| `[0xb0b0…0b07]` / `[8000]` | `InvalidFeeRoute()` `0x7249c41a` | — | — |

**What `TokenLaunched.feeRecipient` will be:**

| Route | `feeRecipient` |
| --- | --- |
| `[]` | the creator |
| `[X]` | X |
| HOLDERS | **the token's own address** |
| split | the splitter |

`feeLocked` is true for HOLDERS and for a split.

### 4.6 Buys, sells and approvals (LaunchRouter)

```js
const keyTuple = (k) => [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks];
const quoteData = (key, zeroForOne, amountIn) => routerIf.encodeFunctionData('quoteExactIn', [keyTuple(key), zeroForOne, amountIn]);
function swapTx(router, { key, zeroForOne, amountIn, minAmountOut, recipient, deadline }) {
  const nativeIn = (zeroForOne ? key.currency0 : key.currency1) === ethers.ZeroAddress;
  return { to: router,
           data: routerIf.encodeFunctionData('swapExactIn', [[keyTuple(key), zeroForOne, amountIn, minAmountOut, recipient, deadline]]),
           value: nativeIn ? BigInt(amountIn) : 0n };          // HYPE in: value = amountIn exactly; ERC-20 in, or any sell: 0
}
// buy: zeroForOne = quoteIsCurrency0 ; sell: zeroForOne = !quoteIsCurrency0   (key / quoteIsCurrency0 from lens.tokenView(token) or the prediction)
// deadline = latest block timestamp + 20n ; minAmountOut = quote * (10000n - slipBps) / 10000n
const approveTx = (token, spender, amount = ethers.MaxUint256) => ({ to: token, data: erc20If.encodeFunctionData('approve', [spender, amount]), value: 0n });
```

**Simulated on the LiquidV pool** (HYPE quote, `quoteIsCurrency0` true; f04):

| Case | Result |
| --- | --- |
| HYPE buy 0.01 HYPE, `value = 10000000000000000`, min = quote | out `211739125162778032259` = quote exactly; 135,891 gas; 324 B calldata |
| same, min = quote + 1 | `TooLittleReceived(211739125162778032259, 211739125162778032260)` `0x4e86d23a` |
| same, value = amountIn + 1 | `IncorrectValue()` `0xd2ade556` |
| same, deadline = block ts − 1 | `Expired(1795794831)` `0xf80dbaea` |
| swap on a pool that does not exist | `PoolNotInitialized()` `0x486aa307`, raw `{"code":3,"message":"execution reverted","data":"0x486aa307"}` |
| quote on a pool that does not exist | `UnexpectedRevert(0x486aa307)` → `PoolNotInitialized` |
| `approve(router, MaxUint256)` on the token | calldata `0x095ea7b3000000000000000000000000c6e9a8e1a99023b67067b8a3605403b8d7b3a157ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff` (68 B), 49,422 gas |
| sell of the whole balance (22,658,136.49 tokens) with no approval | `ERC20InsufficientAllowance(0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157, 0, 22658136496415342153969662)` |
| sell by a real seller with a max allowance (`0x66cAb2813aB96757991E18b739e747F364f28Dc6`, token `0xB56c…0A41`), whole balance `284826785414774301544585`, `zeroForOne` false, value 0, recipient = another address | out `511660463962473709` = quote exactly; 142,082 gas |

**Simulated ERC-20-quote buy** (f05). The KNTQ pool `0x51aad4ed7a3b213826d9da6927be61bf3a0d17336a6ae251804927690d69cd93` has KNTQ as **currency1**, so `quoteIsCurrency0 = false` and the buy is `zeroForOne = false`:

| Item | Value |
| --- | --- |
| buyer | `0x62a35a19e465ea1e2edacc6a013b41fbf1775aa3` (KNTQ allowance to the router) |
| amountIn | `10000000000000000` |
| value | 0 |
| out | `1122662625018946113179` = quote exactly |
| gas | 233,266 |
| value = 1 wei | `IncorrectValue()` |

### 4.7 Cumulative burst quoting

Quote every cumulative input at **one** pinned block, then difference.

```js
const cumulative = (amounts) => { let s = 0n; return amounts.map((a) => (s += BigInt(a))); };
// q[k] = quoteExactIn(key, buyDirection, S_k) at blockTag = pinned block
function burstMinOuts(cumulativeQuotes, slipBps) {
  const outs = []; let prev = 0n;
  for (const q of cumulativeQuotes) { const o = q - prev; outs.push({ expectedOut: o, minOut: (o * BigInt(10000 - slipBps)) / 10000n }); prev = q; }
  return outs;
}
```

**f04, LiquidV pool, block 11,663,724, 1% slippage.** The buys were 0.01, 0.02 and 0.03 HYPE, so S = 0.01, 0.03, 0.06:

| | S_k | quote(S_k) | expected out_k | minOut_k | naive quote(amount_k) |
| --- | --- | --- | --- | --- | --- |
| wallet 1 | 10000000000000000 | 211739125162778032259 | 211739125162778032259 | 209621733911150251936 | 211739125162778032259 |
| wallet 2 | 30000000000000000 | 635211039718865773764 | 423471914556087741505 | 419237195410526864089 | 423476138391867558412 |
| wallet 3 | 60000000000000000 | 1270403072603275053521 | 635192032884409279757 | 628840112555565186959 | 635211039718865773764 |

- **On this deep pool** the naive single quotes overstate the later buys only slightly.
- **On fresh pools** they overstated the second buy by 3.78% and 5.61%. There, the cumulative rule predicted the real `amountOut` within 1 wei on two real runs of back-to-back buys (`trading/out/t2c_sequence.json`).

### 4.8 HYPE sweep amount

```js
// after every other tx from the wallet has landed (docs 2234); dest is the dev EOA
const maxFeePerGas = base * 12n / 10n;          // ≥ 1.1 × base or the RPC refuses fee-low (docs 2233)
const value = balance - 21000n * maxFeePerGas;  // gasLimit exactly 21000n, maxPriorityFeePerGas 0n, type 2, data '0x'
```

**Checked with an `eth_call` that carries the fee fields**, so the node applies the up-front funds check:

| Item | Value |
| --- | --- |
| balance | `34033966986737051800` |
| `maxFeePerGas` | 600120000 |
| value | `34033954384217051800` (passed) |
| value + 1 wei | `{"code":-32003,"message":"err: insufficient funds for gas * price + value: address 0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D have 34033966986737051800 want 34033966986737051801 (supplied gas 21000)"}` |
| plain transfer `eth_estimateGas` to a no-code address | 21,000 |

**The dust left** is 21,000 × (maxFee − base) after the transfer is charged at the base fee with a zero tip (t3).

### 4.9 ERC-20 transfer (funding with a quote; token sweep)

```js
const transferTx = (token, to, amount) => ({ to: token, data: erc20If.encodeFunctionData('transfer', [to, amount]), value: 0n }); // 68-byte calldata
```

**Measured gas:**

| Transfer | Gas |
| --- | --- |
| LiquidV token, the whole balance to a fresh address | 60,834 (f04) |
| launch token to an existing holder | 43,753 (t3) |
| MONTRA to a fresh address | 60,834 (f07) |
| KNTQ to a fresh address | 62,214 (f07) |
| docs | up to about 170k when two reward-earning wallets first settle mid-stream (docs 1414) |

Estimate each time.

### 4.10 Reading the launch receipt

```js
const tl = receipt.logs.find((l) => l.address.toLowerCase() === factory.toLowerCase()
  && l.topics[0] === '0x4961817ce3ab7655aeb0a1693c07f08a5b793c56901461b33bb3753758244c6f');
const ev = factoryIf.parseLog(tl);   // ev.args.token, creator, poolId, configId, quote, quoteIsCurrency0, supply, startTick, feeRecipient, feeLocked, firstBuyIn, firstBuyOut
const ini = receipt.logs.find((l) => l.address.toLowerCase() === poolManager.toLowerCase()
  && l.topics[0] === '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438');
const key = new ethers.Interface(POOL_MANAGER_ABI).parseLog(ini).args; // id, currency0, currency1, fee, tickSpacing, hooks, sqrtPriceX96, tick
```

- **The block.** Use `receipt.blockNumber` and that block's `timestamp`. The latter is the anti-snipe t₀. Never use `token.launchBlock()`, which is HyperEVM's block.
- **The log order of a direct launch** (s06):
  1. `Transfer` (mint to the hook), `Initialized`;
  2. for a split only: `SplitterInitialized`, `FeeSplitterDeployed`;
  3. `PoolRegistered`, `Initialize`, `ModifyLiquidity`;
  4. two `Transfer`s, `PoolSeeded`;
  5. for a first buy only: `FeeAccrued`, PoolManager `Transfer`, `Swap`, `Transfer` to the creator;
  6. `TokenLaunched`, always last.

---

## 5. The Montra RPC

### 5.1 Refusal shape: what the docs say, verbatim

**The docs contain no literal JSON example of a send refusal.** These are the governing lines, quoted exactly:

> docs 2202: "Past a read budget a request answers HTTP `429` with `retry-after` in seconds and a JSON-RPC error of code `-32005`, its `data` naming `montra: "limit"`, a `scope` of `client`, `site` or `all`, and `retryAfter`; there are no other rate-limit headers. A batch of more than 50 calls is refused whole, with code `-32600`."

> docs 2204: "A well-formed request otherwise answers HTTP `200`, a batch with a reply per call, each its own `result` or `error`, so check every reply. A sixth log read in a batch, a node too busy for one call, or a batch's answer grown too large fails that call alone, with code `-32005`, and the calls around it are answered."

> docs 2218: "A refused send is a JSON-RPC error whose `data.montra` says why, beside words for a wallet to show, which may change. One that reverts when the RPC runs it carries no code: its `data` is the revert's bytes. Each answers HTTP `200`, and but for `not-posted` nothing was sent. While sending is switched off, every send answers `-32003`."

**The shape the console should parse.** This is assembled from those lines; none of it was observed, because nothing was sent. Every reply is HTTP 200.

```jsonc
// a refusal: data is an object; the extra fields sit beside "montra" in data (as docs 2202 says for reads)
{"jsonrpc":"2.0","id":1,"error":{"code":-32005,"message":"<words for a wallet; may change>","data":{"montra":"limit","scope":"sender-minute","retryAfter":12}}}
{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"…","data":{"montra":"nonce-high","next":5}}}
{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"…","data":{"montra":"fee-low","need":"<wei>"}}}
// a revert in the RPC's own run: data is the revert bytes (a hex string); the docs say this one "carries no code"
{"jsonrpc":"2.0","id":1,"error":{"message":"…","data":"0x486aa307"}}
```

**Parse rule:**

- `typeof error.data === 'object'` → use `error.data.montra` with its fields;
- `typeof error.data === 'string' && /^0x/.test(error.data)` → revert bytes, decode them by selector (§8.3);
- otherwise → unknown; treat it as permanent and report it.

**Never branch on `message`.** Per docs 2218 its words may change.

**Unknowns.** The JSON types of `next`, `need` and `balance` (number or string) are undocumented, so parse with `BigInt(String(x))`. Whether a revert really arrives without `code` is also undocumented.

### 5.2 Every `data.montra` value (docs 2220-2239, quoted)

| `data.montra` | Code | Docs meaning (verbatim) | Fields named |
| --- | --- | --- | --- |
| `limit` | `-32005` | "A limit above: `scope` says whose, `retryAfter` when it allows again, in seconds." | `scope`, `retryAfter` |
| `budget` | `-32005` | "Montra's gas for posting is spent: `scope` is `day` or `hour`, `reason` `budget-spent` or `budget-hour`, `retryAfter` in seconds." | `scope`, `reason`, `retryAfter` |
| `paused` | `-32005` | "Sends are paused for everyone: `reason` is `inbox-stalled`, `inbox-refused`, `poster-unfunded`, `hyperevm-gas` or `hyperevm-disagree`." | `reason` |
| `busy` | `-32005` | "A moment the RPC can't take it: its queue or its checks are full, or only accounts it knows are being served. Nothing was sent." | — |
| `nodes` | `-32005` | "Elysium's nodes couldn't answer its checks. Nothing was sent." | — |
| `not-posted` | `-32005` | "It couldn't post the transaction, or couldn't confirm it did, so it may yet land: check before sending another." | — |
| `barred` | `-32005` | "It holds an account's sends for an hour after 3 drops of its own doing in an hour, a connection's after 9." | — |
| `in-flight` | `-32005` | "4 of the account's are on their way; or an earlier one waits to be posted again, with `retryAfter`." | `retryAfter` (sometimes) |
| `nonce-low`, `nonce-high` | `-32000` | "The nonce is out of turn: `next` is the one to use." | `next` |
| `nonce-blocked` | `-32000` | "The send at `next` never ran (`dropped`, its hash), and must be cleared before anything after it runs." | `next`, `dropped` (hash) |
| `nonce-pending` | `-32000` | "That nonce is already on its way, and can't be replaced." | — |
| `fee-low` | `-32000` | "The fee cap is under the base fee and 10%: `need`, in wei." | `need` |
| `funds` | `-32000` | "Too little for gas and value, beyond what is on its way: `balance`, in wei." | `balance` |
| `gas-limit`, `gas-low` | `-32000` | "Over the 32,000,000 a transaction may ask for, or too little to run." | — |
| `contract-sender` | `-32000` | "The account has code, and Elysium runs no transaction signed for it (an EIP-7702 delegation is fine)." | — |
| `guard` | `-32000` | "A Safe's launch, or a call setting the registry's `montra`: these never go through the inbox." | — |
| `invalid` | `-32000`, `-32602` | "It can't run as it is: malformed, another chain, a blob or EIP-7702 transaction, over the size cap, a high-s signature, or a second send in one batch." | — |
| `scope` | `-32003` | "A transaction it doesn't carry, as under What it does. It won't be taken however often it is sent." | — |

**`scope` values of a `limit`** (docs 2241-2253). Do not confuse these with `data.montra: "scope"`.

| `scope` | Whose limit |
| --- | --- |
| `sender-minute`, `sender-day` | the account's |
| `client-minute`, `client-day` | the connection's (an IPv4 address, an IPv6 /64) |
| `site-minute`, `site-day` | an IPv6 /48's |
| `network-day` | an IPv4 /24's or an IPv6 /32's |
| `sender-nontrade-day`, `client-nontrade-day`, `site-nontrade-day`, `network-nontrade-day` | the non-trade share of the day |
| `sender-own-minute`, `client-own-minute`, `network-own-minute` | the money-leaving lane |
| `sender-setup-minute`, `client-setup-minute`, `network-setup-minute` | approvals and cancels |
| `all-trade-minute`, `all-own-minute`, `all-setup-minute`, `all-montra-minute`, `all-low-minute` | a lane, everyone together |
| `client-attempts`, `site-attempts` | attempts, refused or not |

Read limits: `scope` is `client`, `site` or `all` (docs 2202).

**`montra_sendStatus`** (docs 2257) should answer `queued`, `posted` (with `l1Hash`, and `messageIndex` once the post is in the inbox), `landed`, `dropped` or `failed`. The last two carry a `code`: `nonce-used`, `not-run`, `not-posted` or `lost`.

It answered `null` for every hash tried (s06, t4). A malformed hash answers `-32602 "montra_sendStatus takes a transaction hash"` (t4).

### 5.3 Error shapes actually observed today (eth_call / eth_estimateGas)

| Case | Raw `error` object |
| --- | --- |
| a revert with data | `{"code":3,"message":"execution reverted","data":"0xccaf07eb…"}` (also `0x7249c41a`, `0xd2ade556`, `0x486aa307`) |
| a revert with no data (`tokenView` of a non-launch) | `{"code":3,"message":"execution reverted","data":"0x"}` |
| insufficient funds, on an `eth_call` carrying `gas` / `maxFeePerGas` | `{"code":-32003,"message":"err: insufficient funds for gas * price + value: address … have … want … (supplied gas 21000)"}` |

On the insufficient-funds case: `-32003` there is a node error on a read, not a send refusal.

### 5.4 `GET https://rpc.montramarkets.xyz/health`

Fetched once, read-only, at 2026-11-27 about 15:48 UTC: HTTP 200, `content-type: application/json; charset=utf-8`.

```json
{
 "ok": true,
 "version": "montra-rpc/1",
 "chainId": 99901,
 "head": "11661320",
 "nodes": [
  { "node": "primary", "head": "11661320", "healthy": true, "slow": false, "behindForMs": 0 },
  { "node": "fallback 1", "head": "11661320", "healthy": true, "slow": false, "behindForMs": 0 }
 ],
 "sends": {
  "enabled": true, "scope": "open", "saffron": true, "plainSwaps": true, "siteRoutes": true, "v3": null,
  "paused": null, "reason": null, "retryAfter": null, "open": 0, "inboxStalled": false,
  "route": "direct", "sequencer": "https://rpc.elysium.kinetiq.xyz",
  "taken": 19220, "repeats": 10, "refused": 4908, "otherErrors": 0, "notTaken": 2142, "unsure": 100, "busy": 0, "held": 389,
  "last5m": { "taken": 23, "repeats": 0, "refused": 5, "otherErrors": 0, "notTaken": 0, "unsure": 0, "busy": 0, "held": 0 },
  "lastTakenAt": "2026-11-27T15:48:09.649Z",
  "lastFailure": { "kind": "not-taken", "why": "HTTP 429", "at": "2026-11-27T15:13:20.007Z" },
  "breaker": { "state": "closed", "since": "2026-11-27T14:49:03.960Z", "until": null, "trips": 112 }
 },
 "poster": null,
 "relay": true
}
```

**Documented fields** (docs 2255):

- `sends.reason` is one of the `paused` reasons, `budget-spent`, `budget-hour`, `off` (sending switched off), or `null`;
- `sends.retryAfter` is the seconds until a budget has room, or `null`.

Everything else is undocumented and may change: `route`, `sequencer`, `breaker`, `saffron`, `plainSwaps`, `siteRoutes`, `v3`, `poster`, `relay` and the counters. The design's preflight gate, `sends.enabled === true && sends.reason === null`, uses `enabled` (undocumented but present) and `reason` (documented).

### 5.5 Chain id and identity

- **`eth_chainId`** returns `"0x1863d"`, which is 99901. `/health` gives `chainId: 99901`, and docs 2147 say "Chain ID: 99901. Currency HYPE, 18 decimals."
- **The identity call** (docs 2261) is `eth_call {to: "0x00000000000000000000000000006d6f6e747261", data: "0x"}`. It returned the ABI-encoded string `montra-rpc/1`:

  ```
  0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000c6d6f6e7472612d7270632f310000000000000000000000000000000000000000
  ```

- **Other reads seen today:**
  - `eth_maxPriorityFeePerGas` gives `0x0`;
  - `eth_gasPrice` gives 1 gwei;
  - the base fee is 0.5000-0.5011 gwei;
  - `ArbGasInfo.getMinimumGasPrice` is 0.5 gwei (t0).

---

## 6. The metadata API (`https://api.montramarkets.xyz`)

Nothing was POSTed. The sources are docs 792-823 and 1966-1975, Montra's site JS (downloaded read-only to `research/launcher/evidence/launch/downloads/js/`), and LiquidV's and Zinc's stored documents.

### 6.1 `POST /api/metadata/image`

| | |
| --- | --- |
| URL | `https://api.montramarkets.xyz/api/metadata/image` |
| Auth | none (docs 794, 1967) |
| Request headers | `content-type: <the file's MIME>`, one of `image/png`, `image/jpeg`, `image/webp`, `image/gif`. The site sends the `File.type`. |
| Body | the raw image bytes (docs 806-810: `body: readFileSync("logo.png")`) |
| Limits | 2 MB at most (the site constant is `2097152` bytes); **20 an hour per connection** (docs 794) |
| Site-side checks (`0w9y-2l5tfmzo.js`) | MIME matches `/^image\/(png|jpeg|webp|gif)$/` ("PNG, JPEG, WebP or GIF only."); `size ≤ 2097152` ("Images are 2 MB at most"); `createImageBitmap` must decode it ("That file does not decode as an image."); width and height ≥ 64 ("At least 64 pixels on each side."); a warning if `|w − h| > 0.02 × max(w, h)` (cropped to the centre) |
| Response (2xx) | JSON. The site reads `{ id, url, uri }` and maps it as `{id: s.id, url: s.url, uri: s.uri ?? s.url}` (`3kj4772gxrlw1.js`, `uploadImage`), so **fall back to `url` if `uri` is absent**. |

**Example response.** This is assembled from LiquidV's public records, not captured from a POST:

```json
{ "id": "2a7a4bcd-5860-4bda-a11c-5da9d531e6e0",
  "url": "https://api.montramarkets.xyz/metadata/2a7a4bcd-5860-4bda-a11c-5da9d531e6e0/image",
  "uri": "ipfs://bafkreic7rbq7oidzey7j4syuo5sd56zd3ma4mjopjx7zvqofwi7puqebqe" }
```

- `url` matches LiquidV's API `imageUrl`, and `uri` matches its on-chain `logo()`.
- The field set is the site's; the exact pairing of id, url and uri for LiquidV is inferred.

### 6.2 `POST /api/metadata`

| | |
| --- | --- |
| URL | `https://api.montramarkets.xyz/api/metadata` |
| Request headers | `content-type: application/json` |
| Body | `{ "name", "symbol", "description", "image"?, "website"?, "twitter"?, "telegram"?, "discord"? }` (docs 794, 815-821). The site's builder (`1w4sax8ues3k7.js`, `L`) adds the keys in this order: `name`, `symbol`, `description`, then `image` if there is one, then the non-empty links in the order `website`, `twitter`, `telegram`, `discord`. Before that, the site trims each field and strips `/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g` (bidi controls) from name, symbol and description. `image` is `image.uri`. |
| Limits | **30 an hour** (docs 794). Field caps from the site: name 48 characters, symbol 16, description 600 characters and 1,200 UTF-8 bytes, each link 256 characters and 512 bytes, and `logo` and `metadataURI` 512 bytes each (`1w4sax8ues3k7.js`, `Z`). |
| Response (2xx) | JSON; the site reads only **`.uri`** (`(await createMetadata(r)).uri`). Its shape is `ipfs://bafkrei…`. The other fields are unverified (probably `{id, url, uri}`, like the image). |

**What the server stores.** It adds `external_url` (equal to `website`) and `attributes`. LiquidV's stored document, fetched from `ipfs.filebase.io`, is:

```json
{"name":"LiquidV","symbol":"LiquidV","description":"","image":"ipfs://bafkreic7rbq7oidzey7j4syuo5sd56zd3ma4mjopjx7zvqofwi7puqebqe","website":"https://liquidv.xyz/","external_url":"https://liquidv.xyz/","twitter":"https://x.com/liquidvxyz","attributes":[{"trait_type":"launch_provider","value":"montra"},{"trait_type":"chain","value":"elysium"}]}
```

- **The URI is a content hash.** It is CIDv1 (raw, sha2-256) of the stored bytes. LiquidV's `ipfs://bafkreie3bq2opnksdjyc6h3vtd62tovmt3sveh7tg3xfl2czuedywn2vxy` was recomputed from those bytes (s07). Identical input therefore gives an identical URI (docs 794).
- **The upload expires.** Anything no launch has named after about an hour may be cleared (docs 794). Upload just before the launch.

### 6.3 Errors

Errors come as a non-2xx response with a JSON body.

- **The docs' sample** reads `body.error ?? r.statusText` (docs 800-803).
- **The site's handler** (`3kj4772gxrlw1.js`, `b`) reads, in order:
  1. `message`, if it is a string;
  2. else `error` plus the first `issues[0]`, formatted as `: <path.join(".")>: <message>`;
  3. else `the API answered <status>`.
- **The API in general** answers `429` for rate limits and `400` for a bad parameter, which it names (docs 1975).

---

## 7. Gas

All measured with `eth_estimateGas`, unless marked "used" (from receipts).

**What a send costs.** Elysium charges `gasUsed × (baseFee + tip)` with no L1 component: `gasEstimateComponents` gives `gasEstimateForL1 = 0`, and receipts carry `gasUsedForL1 = 0` (t0, t3, s04). With tip 0, a generous gas limit costs nothing extra. It only raises the up-front check `balance ≥ value + gasLimit × maxFeePerGas` (docs 2162, 2234).

| Transaction | Measured | Source | Gas limit to use |
| --- | --- | --- | --- |
| Launch, creator route, no first buy | 1,048,830 (s04) / 1,048,648 (f04); used on 41 real launches 850,535-1,124,360, median 963,261 | s04, f04, s03 | `ceil(estimate × 1.3)` (design §4.7), about 1.36M |
| Launch, one recipient `[X]` | 1,061,959 / 1,061,776 | s04, f04 | estimate × 1.3 |
| Launch, HOLDERS | 1,049,615 / 1,049,432 | s04, f04 | estimate × 1.3 |
| Launch, 2-way split | 1,304,228 / 1,304,045; one real split used 1,194,555 | s04, f04, s06 | estimate × 1.3 |
| Launch, 1 HYPE first buy | 1,186,085 / 1,185,902; used on 15 real launches 1,039,975-1,270,046, median 1,145,846 | s04, f04, s03 | estimate × 1.3, about 1.54M |
| Launch, split + 1 HYPE first buy | 1,441,490 | s04 | estimate × 1.3, about 1.87M |
| Launch, ERC-20 row (MONTRA 366, 1 MONTRA first buy) | 1,257,994 / 1,257,823; KNTQ row 40: 1,260,876 | s04, f04 | estimate × 1.3 |
| Launch with a 7,000-character description | 6,056,304 gas, 8,484 B (over the 8 KiB cap, so refused `invalid`) | s04 | refuse such input; the site's 600-character cap keeps a launch about 1.5-1.7 KB |
| HYPE buy (LaunchRouter) | 134,571 (0.001 HYPE, t2); 135,891 (0.01 HYPE, f04); real early buys 149,756-224,210; about +3k inside a window | t2, f04, t1d | `ceil(estimate × 1.25)`; fixed fallback 300,000 |
| ERC-20-quote buy (KNTQ) | 233,266 | t2, f05 | `ceil(estimate × 1.25)` (about 292k); fixed fallback **350,000** (300k leaves only 29% over 233k) |
| Sell (LaunchRouter), recipient self / other | 139,558 / 141,864 (t2); 142,082 (f04) | t2, f04 | `ceil(estimate × 1.25)`; fixed fallback 300,000 |
| `token.approve(router, MaxUint256)` | 49,422 | t2b, f04 | `ceil(estimate × 1.25)`; fallback 80,000 |
| quote `approve` | MONTRA→router 49,422; MONTRA→factory 31,975 (existing allowance); KNTQ→router 39,967 (existing allowance); KNTQ→factory 57,181 (from zero) | f07 | `ceil(estimate × 1.25)`; fallback 80,000 |
| plain HYPE transfer to an EOA | **21,000 exactly** (to a fresh EOA, a funded one, or a reset 7702 address) | t3, f04 | exactly `21000n` |
| plain HYPE to a contract (hook) | 21,232 | t3 | not used by the console (the RPC caps plain transfers to code at 100,000 gas, docs 2171) |
| ERC-20 `transfer` | 43,753 to an existing holder; 60,834 / 61,040 / 62,214 to fresh addresses; docs up to about 170k | t3, f04, f07, docs 1414 | `ceil(estimate × 1.25)`; fallback 200,000 |
| On-chain cost of reverts (if one were posted) | `TooLittleReceived` 132,388; `Expired` 23,684; `PoolNotInitialized` 35,558 | t2 | — (the RPC refuses reverting sends before posting, docs 2162) |

**Hard limits:**

- The RPC refuses `gasLimit > 32,000,000` (`gas-limit`) and too little to run (`gas-low`) (docs 2235).
- Size is capped at 8 KiB. Past 1 KiB, each KiB counts as one more send, so a launch counts 2 and a LaunchRouter swap or an approval counts 1 (docs 2193).

**Cost at 0.5 gwei, tip 0:**

| Transaction | Cost |
| --- | --- |
| a launch | about 0.00052-0.00072 HYPE |
| a buy | about 0.000068 HYPE |
| a plain transfer | 0.0000105 HYPE |

---

## 8. ethers v6 notes (6.17.0, read in `node_modules/ethers/lib.commonjs`)

### 8.1 A fully specified type-2 transaction, so ethers never populates fees

**The risky path is `populateTransaction`.** `signer.sendTransaction(tx)` and `contract.fn(...)` go through `AbstractSigner.populateTransaction` (`providers/abstract-signer.js` lines 65-174):

- **Fee data.** It calls `provider.getFeeData()` unless `type` is 2 or null **and** both `maxFeePerGas` and `maxPriorityFeePerGas` are set. That skip is the "Fully-formed EIP-1559 transaction" branch at lines 91-94.
- **The tip fallback.** `getFeeData()` (`providers/abstract-provider.js` lines 643-673) falls back to `maxPriorityFeePerGas = 1 gwei` when `eth_maxPriorityFeePerGas` fails, and sets `maxFeePerGas = 2 × base + tip` (lines 669-671).
- **Nonce and gas limit.** It also fills the nonce (`pending`) and the gas limit (`estimateGas`).

**Use `Wallet.signTransaction` instead.** It does none of that (`wallet/base-wallet.js` lines 54-75):

1. It resolves `to` and `from`. A hex address needs no provider.
2. It deletes `from`.
3. It runs `Transaction.from(tx)`, signs `unsignedHash`, and returns `serialized`.

It never fetches anything. It also never fills anything, so **any missing field silently becomes 0**. Checked offline: `Transaction.from({to, data, maxFeePerGas})` gives chainId 0, nonce 0, gasLimit 0, tip 0, and type inferred as 2. A chainId-0 transaction would be refused `invalid` ("another chain").

```js
// send/fees.js
async function feeFields(rpc) {                       // rpc = raw JSON-RPC helper
  const b = await rpc('eth_getBlockByNumber', ['latest', false]);
  const base = BigInt(b.baseFeePerGas);
  return { type: 2, chainId: 99901n, maxPriorityFeePerGas: 0n, maxFeePerGas: 2n * base };
}
// send/sender.js
const wallet = new ethers.Wallet(privateKey);         // NO provider: cannot populate, cannot broadcast
const tx = {
  ...(await feeFields(rpc)),                          // type 2, chainId 99901n, tip 0n, maxFee 2×base
  nonce,                                              // from the local tracker (number)
  gasLimit,                                           // bigint, explicit (section 7)
  to, data, value,                                    // value bigint (0n when none)
  accessList: [],
};
const raw = await wallet.signTransaction(tx);
const parsed = ethers.Transaction.from(raw);          // guard: assert what was signed
if (parsed.type !== 2 || parsed.chainId !== 99901n || parsed.maxPriorityFeePerGas !== 0n || parsed.gasLimit !== gasLimit || parsed.nonce !== nonce) throw new Error('bad tx');
const hash = ethers.keccak256(raw);                   // = parsed.hash; persist raw + hash BEFORE sending (docs 2267)
```

**Checked offline (f06, not signed).** This object gave `type 2, chainId 99901, nonce 7, gasLimit 300000, maxFee 1000000000, tip 0`:

```js
{ type: 2, chainId: 99901n, nonce: 7, to: '0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157', data: '0x', value: 1n, gasLimit: 300000n, maxPriorityFeePerGas: 0n, maxFeePerGas: 1000000000n, accessList: [] }
```

| Output | Value |
| --- | --- |
| `unsignedSerialized` | `0x02e78301863d0780843b9aca00830493e094c6e9a8e1a99023b67067b8a3605403b8d7b3a1570180c0` |
| `unsignedHash` | `0x2262f48c591474e24ff474e5e772d56a75de6d7e8d8b0b802aac5ae4236d6399` |

A unit test can assert that a fixed key signs this object to a fixed raw.

**Broadcast with a raw JSON-RPC `fetch`, not `provider.broadcastTransaction`.** ethers' `JsonRpcProvider.getRpcError` (`providers/provider-jsonrpc.js` lines 675-750) rewrites `eth_sendRawTransaction` errors by matching the message text:

- `/insufficient funds/` becomes `INSUFFICIENT_FUNDS`;
- `/nonce/` with `/too low/` becomes `NONCE_EXPIRED`;
- anything else becomes `UNKNOWN_ERROR`.

The JSON-RPC `error` survives only under `e.info.error` / `e.error`. The console needs `error.data.montra` and must not key on the message (docs 2218). Send `{"jsonrpc":"2.0","id":n,"method":"eth_sendRawTransaction","params":[raw]}` yourself and apply §5.1. This is also the single point the `DRY_RUN` guard wraps.

### 8.2 `eth_call` with a `from` and a `value`

**Through ethers.** Verified in f04 against the Montra RPC:

```js
const provider = new ethers.JsonRpcProvider('https://rpc.montramarkets.xyz', 99901, { staticNetwork: true, batchMaxCount: 1 });
try {
  const ret = await provider.call({ from: dev, to: factory, data, value, blockTag: 'latest' });   // value: bigint (wei)
  const { token, poolId } = factoryIf.decodeFunctionResult('launch', ret);
} catch (e) {
  // e.code === 'CALL_EXCEPTION'; e.data = revert bytes (spelunkData needs /revert/ in the message and hex data)
  // observed: shortMessage "execution reverted (unknown custom error)", e.data "0xccaf07eb…", e.info.error.code === 3
}
// a non-view function (quoteExactIn): staticCall
const router = new ethers.Contract(routerAddr, ROUTER_ABI, provider);
const out = await router.quoteExactIn.staticCall(keyTuple(key), zeroForOne, amountIn, { blockTag: pinned }); // == raw eth_call (checked)
```

**Through raw JSON-RPC.** This is what f04 used:

```json
{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"from":"0xdDe7…134D","to":"0x38D3…cD15","data":"0x579ba2d5…","value":"0xde0b6b3a7640000"},"latest"]}
```

- **Value encoding.** Encode `value` with `ethers.toQuantity(bigint)`, which gives a hex quantity with no leading zeros.
- **The up-front funds check.** To make the node apply it, as in the sweep pre-check, also pass `gas`, `maxFeePerGas`, `maxPriorityFeePerGas` and `type: "0x2"`.
- **Shortfall errors are not reverts.** A shortfall comes back as `{"code":-32003,"message":"err: insufficient funds for gas * price + value: …"}`. Through `provider.call`, that message has no "revert" and no data. By ethers' code, `getRpcError` (lines 693-697) would then produce a `CALL_EXCEPTION` with `data: null`; this path was read in the source, not run. Use raw JSON-RPC when you need to tell a shortfall from a revert.
- **A funded `from` is required.** Simulation needs it, and state overrides are not served (s04).

### 8.3 Decoding custom errors

```js
// one Interface with every error a console send can meet (dedupe by selector); recipes.js builds it from §1
function decodeRevert(data) {
  const layers = []; let d = data;
  for (let k = 0; k < 4 && d && d !== '0x'; k++) {
    const e = errorsIf.parseError(d);               // ErrorDescription { name, selector, signature, args } or null
    if (!e) { layers.push({ name: 'unknown', selector: ethers.dataSlice(d, 0, 4), data: d }); break; }
    layers.push({ name: e.name, selector: e.selector, args: e.args.toArray() });
    if (e.name === 'UnexpectedRevert' || e.name === 'UnexpectedRevertBytes') { d = e.args[0]; continue; } // quoteExactIn / V4Quoter wrapper
    if (e.name === 'WrappedError') { d = e.args[2]; continue; }                                         // hook refusal (docs 579)
    break;
  }
  return layers;
}
```

**How `Interface.parseError` behaves** (`abi/interface.js` lines 1073-1081):

- It looks the selector up with `getError()`. That checks `BuiltinErrors` first (`Error(string)` `0x08c379a0`, `Panic(uint256)` `0x4e487b71`), then the ABI's errors.
- It returns **`null`**, and does not throw, for an unknown selector.
- `e.args` is a `Result`; named fields work, e.g. `e.args.received` for `FirstBuySlippage`.

**Checked offline (f06), on bytes captured from the RPC:**

| Input | `decodeRevert` result |
| --- | --- |
| `0xccaf07eb…` | `FirstBuySlippage(22884051052987442311586436, 2^256−1)` |
| `0x7249c41a` | `InvalidFeeRoute` |
| `0xd2ade556` | `IncorrectValue` |
| `0x486aa307` | `PoolNotInitialized` |
| `0xc47bc67c…` (`UnexpectedRevert` around `0x486aa307`) | `UnexpectedRevert` → `PoolNotInitialized` |
| `Error(string)` "ERC20: insufficient allowance" | `Error` with that string |
| `0xdeadbeef` | `null` |

**One selector, two contracts.** Selectors shared across contracts (`IncorrectValue` `0xd2ade556` on both the factory and the router, `SafeERC20FailedOperation`, `ZeroAddress`, `ReentrancyGuardReentrantCall`, `NotPoolManager`) decode identically. Tell them apart by which transaction failed, not by the selector.

---

## 9. What is not verified, and where this differs from other documents

**Not verified (all read-only limits):**

- **No send was made,** so nothing about the RPC's send path is observed:
  - the exact JSON of a send refusal (§5.1 is assembled from the docs);
  - the JSON types of `next`, `need` and `balance`;
  - whether a send-time revert really omits `code`;
  - whether the RPC carries each recipe as documented.
- **The metadata responses** were not captured. The image response shape comes from the site JS; the document response is known only to have `.uri`; the example values in §6.1 are assembled from LiquidV's public records. The server-side checks (status codes, re-validation) are unknown.
- **`LaunchesPaused` and `QuoteNotEnabled`** cannot be produced read-only. The other errors marked "no" in §1.2 were classified by name and context only.
- **`montra_sendStatus`** answered `null` in every test, so its documented states are unobserved.
- **The ethers `CALL_EXCEPTION` with `data: null`** for an `eth_call` funds error (§8.2) was read in the source, not run.
- **The splitter salt** (= raw `poolId`) is empirical, from 4 splitters including HUNG. The docs never state it.

**Discrepancies with the design doc and the task wording:**

- **Wrong refusal codes in the design.**
  - Design §7's refusal table lists `all-low-minute` as a `data.montra` value. It is a `scope` value of `limit` (docs 2252).
  - The same table omits `guard`, `gas-limit` and `gas-low` (docs 2235, 2237). Map `gas-limit` / `gas-low` to "fix the gas limit" and `guard` to permanent.
- **`PoolNotInitialized`** is a PoolManager error passed through by `swapExactIn`, not a LaunchRouter error (§1.4).
- **The anti-snipe reads span three contracts.**
  - `buyFeeSchedule` is on LaunchLens.
  - `buyEffectiveTotalFee` is a field of `tokenView` / `poolView`.
  - `currentBuyFeeRate` is on the hook.
  - `buyTaxRate` / `sellTaxRate` are on the token.
  - `FirstBuySlippage` is the factory's.
- **Approval gas.** The trading research's "approvals about 60k" holds for `token.approve(router)` (49,422), but a quote approval from zero measured 57,181 (KNTQ→factory). Estimate approvals each time.
- **The ERC-20-quote buy gas cap.** Measured at 233,266, an ERC-20-quote buy leaves little room under the trading research's "cap about 300k". §7 suggests a fallback of 350k.
