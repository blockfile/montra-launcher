'use strict';
const { AbiCoder, keccak256, getCreate2Address, concat, getAddress, ZeroHash, MaxUint256, randomBytes, hexlify } = require('ethers');
const { FACTORY, POOL_MANAGER, HYPE } = require('./abi');
const { callView, txFor } = require('./call');
const { decodeRevert } = require('./errors');

const coder = AbiCoder.defaultAbiCoder();
const DYNAMIC_FEE = 0x800000;
const TICK_SPACING = 200;
const CLONE_PREFIX = '0x3d602d80600a3d3981f3363d3d373d3d3d363d73';
const CLONE_SUFFIX = '0x5af43d82803e903d91602b57fd5bf3';

class LaunchSimulationError extends Error {
  constructor(message, revert) { super(message); this.name = 'LaunchSimulationError'; this.revert = revert; }
}

const newSalt = () => hexlify(randomBytes(32));

// EIP-1167 creation code hash for a master (facts 2.1, 2.4).
const cloneInitCodeHash = (master) => keccak256(concat([CLONE_PREFIX, getAddress(master), CLONE_SUFFIX]));

function predictTokenLocal({ factory, sender, salt, tokenMaster }) {
  const innerSalt = keccak256(coder.encode(['address', 'bytes32'], [sender, salt]));
  return getCreate2Address(getAddress(factory), innerSalt, cloneInitCodeHash(tokenMaster));
}

// Splitter: CREATE2(factory, salt = raw poolId, clone of splitterMaster) (facts 2.3).
function predictSplitterLocal({ factory, splitterMaster, poolId }) {
  return getCreate2Address(getAddress(factory), poolId, cloneInitCodeHash(splitterMaster));
}

function poolKeyFor({ quote, token, hook }) {
  const q = getAddress(quote);
  const t = getAddress(token);
  const [currency0, currency1] = BigInt(q) < BigInt(t) ? [q, t] : [t, q];
  return { currency0, currency1, fee: DYNAMIC_FEE, tickSpacing: TICK_SPACING, hooks: getAddress(hook) };
}

function poolIdOf(key) {
  return keccak256(coder.encode(['address', 'address', 'uint24', 'int24', 'address'], [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
}

function buildLaunchParams(i) {
  const s = i.socials || {};
  return {
    name: i.name,
    symbol: i.symbol,
    metadataURI: i.metadataURI,
    profile: {
      logo: i.logoURI,
      description: i.description || '',
      socials: { telegram: s.telegram || '', twitter: s.twitter || '', discord: s.discord || '', website: s.website || '', extra: '' },
    },
    configId: i.configId,
    supply: i.supply ?? 0n,
    salt: i.salt,
    feeRecipients: i.feeRecipients || [],
    feeShares: i.feeShares || [],
    firstBuyAmount: i.firstBuyAmount ?? 0n,
    firstBuyMinOut: i.firstBuyMinOut ?? 0n,
    permit: { deadline: 0n, v: 0, r: ZeroHash, s: ZeroHash },
  };
}

const encodeLaunch = (params) => FACTORY.encodeFunctionData('launch', [params]);

function launchValue({ quote, launchFee, firstBuyAmount }) {
  return getAddress(quote) === HYPE ? launchFee + firstBuyAmount : launchFee;
}

async function predictTokenOnChain(rpc, factory, { sender, salt, configId }) {
  const [addr] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'predictTokenAddress', args: [sender, salt, configId] });
  return getAddress(addr);
}

async function predictSplitterOnChain(rpc, factory, { configId, poolId }) {
  const [addr] = await callView(rpc, { to: factory, iface: FACTORY, fn: 'predictSplitterAddress', args: [configId, poolId] });
  return getAddress(addr);
}

function launchCall({ factory, from, params, value }) {
  return { to: factory, iface: FACTORY, fn: 'launch', args: [params], from, value };
}

// Facts 4.3: probe with minOut = max; FirstBuySlippage(received, minimum) carries the real output.
async function quoteFirstBuy(rpc, { factory, from, params, value }) {
  const probe = { ...params, firstBuyMinOut: MaxUint256 };
  try {
    await rpc.call('eth_call', [txFor(launchCall({ factory, from, params: probe, value })), 'latest']);
  } catch (err) {
    const revert = decodeRevert(err.data);
    if (revert && revert.name === 'FirstBuySlippage') return BigInt(revert.args[0]);
    if (!revert) throw err;
    throw new LaunchSimulationError(revert.message, revert);
  }
  throw new Error('a first-buy probe with minOut = max did not revert; refusing to guess its output');
}

async function simulateLaunch(rpc, opts) {
  try {
    const r = await callView(rpc, launchCall(opts));
    return { token: getAddress(r[0]), poolId: r[1] };
  } catch (err) {
    const revert = err.revert || decodeRevert(err.data);
    throw new LaunchSimulationError(revert ? revert.message : err.message, revert);
  }
}

async function estimateLaunchGas(rpc, opts) {
  const est = BigInt(await rpc.call('eth_estimateGas', [txFor(launchCall(opts))]));
  return (est * 13n + 9n) / 10n;
}

// Field names follow implementation-facts.md 1.2 (TokenLaunched) and 1.3 (Initialize).
function decodeLaunchReceipt(receipt, { factory, poolManager }) {
  let launched = null;
  let init = null;
  for (const log of receipt.logs || []) {
    const addr = getAddress(log.address);
    if (addr === getAddress(factory)) {
      try { const p = FACTORY.parseLog(log); if (p && p.name === 'TokenLaunched') launched = p; } catch { /* other factory event */ }
    } else if (addr === getAddress(poolManager)) {
      try { const p = POOL_MANAGER.parseLog(log); if (p && p.name === 'Initialize') init = p; } catch { /* other pool manager event */ }
    }
  }
  if (!launched) throw new Error('no TokenLaunched event in the launch receipt');
  const a = launched.args;
  return {
    token: getAddress(a.token),
    poolId: a.poolId,
    creator: getAddress(a.creator),
    configId: Number(a.configId),
    quote: getAddress(a.quote),
    quoteIsCurrency0: a.quoteIsCurrency0,
    supply: BigInt(a.supply),
    startTick: Number(a.startTick),
    feeRecipient: getAddress(a.feeRecipient),
    feeLocked: a.feeLocked,
    firstBuyIn: BigInt(a.firstBuyIn),
    firstBuyOut: BigInt(a.firstBuyOut),
    key: init ? { currency0: getAddress(init.args.currency0), currency1: getAddress(init.args.currency1), fee: Number(init.args.fee), tickSpacing: Number(init.args.tickSpacing), hooks: getAddress(init.args.hooks) } : null,
  };
}

module.exports = {
  newSalt, predictTokenLocal, predictSplitterLocal, predictTokenOnChain, predictSplitterOnChain, poolKeyFor, poolIdOf,
  buildLaunchParams, encodeLaunch, launchValue, quoteFirstBuy, simulateLaunch, estimateLaunchGas,
  decodeLaunchReceipt, LaunchSimulationError, DYNAMIC_FEE, TICK_SPACING,
};
