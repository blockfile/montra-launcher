'use strict';
// A fake ctx for preflight (jobs/preflight.test.js, routes/launch.test.js). Every read is
// served from `state`; nothing reaches the network, and any touch of the send side is recorded.
const { MaxUint256, getAddress, toQuantity } = require('ethers');
const { FACTORY, ERC20, HYPE, ALL_ERRORS } = require('../../src/montra/abi');
const { normalizeRow } = require('../../src/montra/rows');
const L = require('../../src/montra/launch');
const { RpcError } = require('../../src/rpc/client');
const { fakeRpc } = require('./fakeRpc');
const { ethCallHandler } = require('./ethCall');

// Today's address book (implementation-facts.md §0), used as fixtures only.
const ADDR = Object.freeze({
  factory: '0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15',
  lens: '0xb4c202910C40C3A83F6C55683460790AaEc487d4',
  router: '0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157',
  poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1',
  quoteRegistry: '0x91756E3174d58482FbE59E1162573A69519c60Eb',
  universalRouter: '0xA13f7611115752DEB2B13813BDDE16A5073e4b45',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  quoter: '0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5',
  hooks: ['0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC'],
});
const MODS = Object.freeze({
  hook: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC',
  tokenMaster: '0x10B0292Fb853966d3039D80BbEF98B1A9507F55F',
  splitterMaster: '0x02590b55416E03FE7a3413b4e8A6BbD7E9326A6B',
});
const REGISTRY = '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7';
const MONTRA = '0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327';
const ONE = 10n ** 18n;
const BASE_FEE = 500_000_000n; // 0.5 gwei
const GAS_ESTIMATE = 1_000_000n;
const BASE_SUPPLY = 10n ** 27n;

const cfg = (o) => ({ moduleSetId: 0, baseSupply: BASE_SUPPLY, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0, totalFeePips: 10000, enabled: true, exists: true, ...o });
const ROWS = [
  normalizeRow(0, cfg({ quote: HYPE })),
  normalizeRow(5, cfg({ quote: HYPE, earlyBuyFeeStartPips: 990000, earlyBuyFeeWindow: 5 })),
  normalizeRow(366, cfg({ quote: MONTRA })),
];
const QUOTES = [
  { address: HYPE, symbol: 'HYPE', decimals: 18, native: true },
  { address: MONTRA, symbol: 'MONTRA', decimals: 18, native: false },
];

const revert = (name, args = []) => new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult(name, args) });
// The linear curve the brief names; tests override it with a concave one to prove the differencing.
const LINEAR = (amountIn) => amountIn * 1000n;

function makePreflightCtx(over = {}) {
  const state = {
    launchEnabled: true,
    launchFee: 0n,
    health: { ok: true, sends: { enabled: true, reason: null, retryAfter: null }, route: 'direct', reason: null },
    baseFee: BASE_FEE,
    code: {}, // address -> bytecode (default '0x')
    codeFn: null, // (checksummed address) -> bytecode | null, consulted before `code`
    balance: {}, // address -> HYPE wei (default 1,000 HYPE)
    erc20: {}, // `${owner}` -> balance, `${owner}>${spender}` -> allowance, for MONTRA
    curve: LINEAR, // first-buy output for an input amount
    tokenOnChain: null, // (sender, salt) -> address, to make the factory disagree
    splitterOnChain: null, // (poolId) -> address
    simToken: null, // a token the simulation returns instead of the CREATE2 one
    simError: null, // an error the (non-probe) launch simulation throws
    menu: ROWS,
    quotes: QUOTES,
    ...over,
  };
  const balanceOf = (a) => state.balance[getAddress(a)] ?? 1000n * ONE;
  const rowOf = (configId) => state.menu.find((r) => r.id === Number(configId));

  // The factory's launch, as an eth_call: the node checks the funds for the value first,
  // the factory checks the value, pulls an ERC-20 first buy, then FirstBuySlippage.
  function launch([p], tx) {
    const row = rowOf(p.configId);
    const value = BigInt(tx.value || 0);
    if (value > balanceOf(tx.from)) {
      throw new RpcError({ code: -32003, message: `err: insufficient funds for gas * price + value: address ${tx.from} have ${balanceOf(tx.from)} want ${value}` });
    }
    const native = row.quote === HYPE;
    if (value !== (native ? state.launchFee + p.firstBuyAmount : state.launchFee)) throw revert('IncorrectValue');
    if (!native && p.firstBuyAmount > 0n) {
      const from = getAddress(tx.from);
      if ((state.erc20[`${from}>${ADDR.factory}`] ?? 0n) < p.firstBuyAmount) throw revert('Error', ['ERC20: insufficient allowance']);
      if ((state.erc20[from] ?? 0n) < p.firstBuyAmount) throw revert('Error', ['ERC20: transfer amount exceeds balance']);
    }
    if (p.firstBuyAmount > 0n) {
      const received = state.curve(p.firstBuyAmount);
      if (received < p.firstBuyMinOut) throw revert('FirstBuySlippage', [received, p.firstBuyMinOut]);
    }
    if (state.simError) throw state.simError;
    const token = state.simToken || L.predictTokenLocal({ factory: ADDR.factory, sender: tx.from, salt: p.salt, tokenMaster: MODS.tokenMaster });
    return [token, L.poolIdOf(L.poolKeyFor({ quote: row.quote, token, hook: MODS.hook }))];
  }

  const read = fakeRpc({
    eth_call: ethCallHandler({
      [ADDR.factory]: { iface: FACTORY, fns: {
        launchEnabled: () => [state.launchEnabled],
        launchFee: () => [state.launchFee],
        getModuleSet: () => [[MODS.hook, MODS.tokenMaster, MODS.splitterMaster, true]],
        predictTokenAddress: ([sender, salt]) => [state.tokenOnChain ? state.tokenOnChain(sender, salt) : L.predictTokenLocal({ factory: ADDR.factory, sender, salt, tokenMaster: MODS.tokenMaster })],
        predictSplitterAddress: ([, poolId]) => [state.splitterOnChain ? state.splitterOnChain(poolId) : L.predictSplitterLocal({ factory: ADDR.factory, splitterMaster: MODS.splitterMaster, poolId })],
        launch,
      } },
      [MONTRA]: { iface: ERC20, fns: {
        balanceOf: ([owner]) => [state.erc20[getAddress(owner)] ?? 0n],
        allowance: ([owner, spender]) => [state.erc20[`${getAddress(owner)}>${getAddress(spender)}`] ?? 0n],
      } },
    }),
    eth_getCode: ([a]) => (state.codeFn && state.codeFn(getAddress(a))) || state.code[getAddress(a)] || '0x',
    eth_getBalance: ([a]) => toQuantity(balanceOf(a)),
    eth_getTransactionCount: () => '0x3',
    eth_estimateGas: () => toQuantity(GAS_ESTIMATE),
    eth_getBlockByNumber: () => ({ number: '0xb1f0a7', timestamp: '0x6b0a0000', baseFeePerGas: toQuantity(state.baseFee) }),
  });

  const uploads = [];
  const images = [];
  const touchedSendSide = [];
  const trap = (name) => new Proxy({}, { get: (t, k) => { touchedSendSide.push(`${name}.${String(k)}`); return () => { throw new Error(`preflight touched ${name}.${String(k)}`); }; } });

  const ctx = {
    state,
    uploads,
    images,
    touchedSendSide,
    config: { dryRun: true, chainId: 99901, apiKey: 'k', firstBuyMaxSupplyPct: 10, defaultSlippageBps: 100, montraRegistry: REGISTRY, maxWallets: 25 },
    now: () => 1_000_000_000_000,
    read,
    sender: trap('sender'),
    sendRpc: trap('sendRpc'),
    montra: {
      addresses: async () => ADDR,
      menu: async () => state.menu,
      quotes: async () => state.quotes,
    },
    metadata: {
      uploadDocument: async (doc) => { uploads.push(doc); return { uri: 'ipfs://doc' }; },
      uploadImage: async (bytes, type) => { images.push({ bytes, type }); return { id: 'i1', uri: 'ipfs://img', url: 'https://api.example/metadata/i1/image' }; },
    },
    rpcHealth: async () => state.health,
  };
  return ctx;
}

module.exports = { makePreflightCtx, ADDR, MODS, REGISTRY, MONTRA, ONE, BASE_FEE, GAS_ESTIMATE, BASE_SUPPLY, ROWS, QUOTES, LINEAR, revert, cfg };
