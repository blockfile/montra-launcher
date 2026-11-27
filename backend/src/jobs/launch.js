'use strict';
// The launch job (design §4, LAUNCH + BUY). It sends exactly what the Preflight plan says:
// the dev wallet's launch (after an ERC-20 row's factory approval), confirmed against the
// predictions, then, once any anti-snipe window has ended, one paced buy per wallet with a
// sell approval after each. A launch is permanent, so every path below fails closed.
const { getAddress, toQuantity } = require('ethers');
const { FACTORY, ERC20 } = require('../montra/abi');
const { callMany, latestBlock } = require('../montra/call');
const { isKnownHook } = require('../montra/registry');
const { getModuleSet } = require('../montra/rows');
const L = require('../montra/launch');
const T = require('../montra/trade');
const { waitForWindowEnd } = require('../montra/antisnipe');
const { feeFields } = require('../send/fees');
const { runStep, clearStep } = require('./steps');
const { sendsClosedReason, expireDeadTrades, expiredOnResend } = require('./pending');
const { pctOfSupply, capFirstBuyTokens } = require('../../../shared/supplyShare');
const { formatUnits } = require('../../../shared/units');

const BUY_DEADLINE_S = 300; // quotes are protected by minOut; the deadline only bounds a stuck send
const RETRY_REVERTS = new Set(['TooLittleReceived', 'Expired']);
const PRICING_TRIES = 3; // the new pool may not be visible on every read node at once
const BLOCK_TIME_TRIES = 3;
const MAX_PINS = 30; // latest-block reads while a lagging node still answers from inside the window
const MAX_SLIPPAGE_BPS = 5000;

// A sleep that ends the job when the operator presses Stop (the runner records it as stopped).
const pauser = (ctx, handle, message) => async (ms) => {
  if (handle.shouldStop()) throw Object.assign(new Error(message), { stopped: true });
  await ctx.sleep(ms);
};

const hype = (wei) => formatUnits(wei, 18, 18);
const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const succeeded = (receipt) => receipt.status === '0x1' || receipt.status === 1 || receipt.status === 1n || receipt.status === '1';
const mayBePosted = (s) => Boolean(s && (s.status === 'mined' || ((s.status === 'signed' || s.status === 'sent') && s.raw)));
const missing = (name) => new Error(`plan field ${name} is missing; run Preflight again`);

// A plan bigint (a decimal string) as a BigInt. Never defaults: a null or absent field is an error.
function big(v, name) {
  if (v === null || v === undefined || v === '') throw missing(name);
  if (typeof v === 'bigint' && v >= 0n) return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^[0-9]+$/.test(v)) return BigInt(v);
  throw new Error(`plan field ${name} is not a whole number; run Preflight again`);
}

// The plan's stringified LaunchParams back into the ABI shape: every uint field a BigInt.
function toBig(params) {
  if (!params || typeof params !== 'object') throw missing('params');
  const { permit } = params;
  if (!permit || typeof permit !== 'object') throw missing('params.permit');
  return {
    ...params,
    configId: big(params.configId, 'params.configId'),
    supply: big(params.supply, 'params.supply'),
    firstBuyAmount: big(params.firstBuyAmount, 'params.firstBuyAmount'),
    firstBuyMinOut: big(params.firstBuyMinOut, 'params.firstBuyMinOut'),
    permit: { ...permit, deadline: big(permit.deadline, 'params.permit.deadline') },
  };
}

function slippageOf(plan) {
  const bps = plan.slippageBps;
  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_SLIPPAGE_BPS) throw missing('slippageBps');
  return BigInt(bps);
}

// CREATE2 depends on the sender: the dev wallet must still be the one the plan predicted for.
function devSigner(keystore, plan) {
  if (!plan.dev || !plan.dev.address) throw missing('dev');
  const changed = new Error('The dev wallet changed since Preflight; run Preflight again.');
  const dev = keystore.devWallet();
  if (!sameAddress(dev.address, plan.dev.address)) throw changed;
  const signer = keystore.signer(dev.id);
  if (!sameAddress(signer.address, plan.dev.address)) throw changed;
  return signer;
}

// Every value the plan relied on, read fresh. Any difference stops the job before a send.
async function assertUnchanged(ctx, plan) {
  if (!plan.addresses) throw missing('addresses');
  if (!plan.row) throw missing('row');
  const launchFee = big(plan.launchFee, 'launchFee');
  const stale = (changed) => new Error(`Montra changed ${changed.join(', ')} since Preflight; run Preflight again.`);
  const addrs = await ctx.montra.addresses({ fresh: true });
  // A moved contract is reason enough: nothing is read from an address the plan never saw.
  const moved = [['factory', 'factory'], ['router', 'router'], ['lens', 'lens'], ['poolManager', 'pool manager']]
    .filter(([k]) => !sameAddress(addrs[k], plan.addresses[k])).map(([, label]) => `the ${label} address`);
  if (moved.length) throw stale(moved);
  const menu = await ctx.montra.menu({ fresh: true });
  const [[enabled], [fee]] = await callMany(ctx.read, [
    { to: addrs.factory, iface: FACTORY, fn: 'launchEnabled' },
    { to: addrs.factory, iface: FACTORY, fn: 'launchFee' },
  ]);
  const changed = [];
  if (!enabled) changed.push('the launch switch (launches are off)');
  if (BigInt(fee) !== launchFee) changed.push('the launch fee');
  const row = menu.find((r) => r.id === plan.row.id);
  const rowSame = row && row.exists !== false && row.enabled && row.quote === plan.row.quote && row.totalFeePips === plan.row.totalFeePips
    && row.moduleSetId === plan.row.moduleSetId && JSON.stringify(row.window) === JSON.stringify(plan.row.window);
  if (!rowSame) changed.push('the launch row');
  else {
    const mods = await getModuleSet(ctx.read, addrs.factory, row.moduleSetId);
    if (!sameAddress(mods.hook, plan.addresses.hook)) changed.push("the row's pool hook");
  }
  if (changed.length) throw stale(changed);
  return addrs;
}

async function assertSendsOpen(ctx) {
  const why = sendsClosedReason(await ctx.rpcHealth());
  if (why) throw new Error(`The Montra RPC is not accepting sends right now (${why}). Nothing was signed; press Resume once it is.`);
}

function simReason(err) {
  return err && err.revert ? err.revert.name : (err && err.message) || 'no answer';
}

// The exact launch, from the dev wallet with the exact value: it must give the predicted pair.
async function assertSimulates(ctx, { factory, dev, params, value, predicted }) {
  let sim;
  try {
    sim = await L.simulateLaunch(ctx.read, { factory, from: dev.address, params, value });
  } catch (err) {
    throw new Error(`The launch no longer simulates (${simReason(err)}). The launch was not signed; run Preflight again.`);
  }
  if (sim.token !== predicted.token || sim.poolId !== predicted.poolId) {
    throw new Error(`The launch simulation returned token ${sim.token} (pool ${sim.poolId}), not the predicted ${predicted.token}. The launch was not signed; run Preflight again.`);
  }
}

// ERC-20 row whose first buy could not be quoted before the factory approval (Preflight left
// firstBuyMinOut and gasLimit null). Runs after that approval has landed, before signing, and
// persists the result so a resume signs exactly these params.
async function finalizeFirstBuy(ctx, handle, { dev, addrs, predicted }) {
  const plan = handle.get().data.plan;
  const value = big(plan.value, 'value');
  const supply = big(plan.supply, 'supply');
  const pct = ctx.config.firstBuyMaxSupplyPct;
  const notSigned = 'The launch was not signed.';
  const opts = (minOut) => ({ factory: addrs.factory, from: dev.address, params: toBig({ ...plan.params, firstBuyMinOut: minOut.toString() }), value });

  let expectedOut;
  try {
    expectedOut = await L.quoteFirstBuy(ctx.read, opts(0n));
  } catch (err) {
    throw new Error(`Could not quote the first buy after the factory approval (${simReason(err)}). ${notSigned} Press Resume to try again.`);
  }
  if (expectedOut > capFirstBuyTokens(supply, pct)) {
    throw new Error(`The first buy would get ${pctOfSupply(expectedOut, supply)}% of the supply, above the ${pct}% cap (FIRST_BUY_MAX_SUPPLY_PCT). ${notSigned} Lower it and run Preflight again.`);
  }
  const minOut = (expectedOut * 99n) / 100n;
  const exact = opts(minOut);
  await assertSimulates(ctx, { factory: addrs.factory, dev, params: exact.params, value, predicted });
  let gasLimit;
  try {
    gasLimit = await L.estimateLaunchGas(ctx.read, exact);
  } catch (err) {
    throw new Error(`Could not estimate the launch gas (${err.message}). ${notSigned} Press Resume to try again.`);
  }
  const { maxFeePerGas } = await feeFields(ctx.read, ctx.config.chainId);
  const balance = BigInt(await ctx.read.call('eth_getBalance', [dev.address, 'latest']));
  const need = value + gasLimit * maxFeePerGas;
  if (balance < need) {
    throw new Error(`The dev wallet holds ${hype(balance)} HYPE; the launch needs up to ${hype(need)} HYPE. ${notSigned} Fund the dev wallet, then press Resume.`);
  }
  handle.update((j) => {
    const p = j.data.plan;
    p.params.firstBuyMinOut = minOut.toString();
    p.gasLimit = gasLimit.toString();
    p.firstBuy = { ...p.firstBuy, expectedOut: expectedOut.toString(), minOut: minOut.toString(), pctOfSupply: pctOfSupply(expectedOut, supply) };
    p.finalizedAt = ctx.now();
  });
  handle.log(`First buy quoted after the factory approval: ${expectedOut} tokens (${pctOfSupply(expectedOut, supply)}% of supply), minimum ${minOut}. The launch simulates to the predicted token; gas limit ${gasLimit}.`);
  return handle.get().data.plan;
}

// Everything before a fresh launch signature. Returns the launch tx, or null when a dry run
// stops here (an ERC-20 row whose first buy can only be quoted after a real approval).
async function prepareLaunch(ctx, handle, { dev, predicted }) {
  let plan = handle.get().data.plan;
  const value = big(plan.value, 'value');
  if (plan.needsFactoryApproval) {
    toBig({ ...plan.params, firstBuyMinOut: plan.params && plan.params.firstBuyMinOut !== null ? plan.params.firstBuyMinOut : '0' });
    big(plan.firstBuy && plan.firstBuy.amountIn, 'firstBuy.amountIn');
    big(plan.supply, 'supply');
    if (!plan.quote || !plan.quote.address) throw missing('quote');
  } else {
    toBig(plan.params);
    big(plan.gasLimit, 'gasLimit');
  }

  // An approval from an earlier run that may be on the wire is settled first, whatever changed.
  const approveTx = (factory) => ({ ...T.buildApprove({ token: getAddress(plan.quote.address), spender: factory, amount: big(plan.firstBuy.amountIn, 'firstBuy.amountIn') }), gasLimit: T.GAS.approve });
  if (plan.needsFactoryApproval && mayBePosted(handle.get().steps.approveFactory)) {
    await runStep(ctx, handle, 'approveFactory', { wallet: dev, kind: 'approval', priority: 0, tx: {} });
  }

  const addrs = await assertUnchanged(ctx, plan);
  await assertSendsOpen(ctx);
  if ((await ctx.read.call('eth_getCode', [predicted.token, 'latest'])) !== '0x') {
    throw new Error(`The predicted token ${predicted.token} already has code, but this job has no launch on record that may have created it. Nothing was signed; check the dev wallet's transactions, then run Preflight again.`);
  }

  let finalized = false;
  if (plan.needsFactoryApproval) {
    const out = await runStep(ctx, handle, 'approveFactory', { wallet: dev, kind: 'approval', priority: 0, tx: approveTx(addrs.factory) });
    if (out && out.dropped) throw new Error('The factory approval was dropped by a later check; this job will not sign it again. Run Preflight again.');
    if (out && out.dryRun) {
      handle.update((j) => { j.data.result = { launch: null, buys: [], teamPct: null, dryRun: true }; });
      handle.log(`DRY RUN: the factory approval was signed, not sent. The first-buy quote, its cap, the launch simulation and its gas run at real launch time, after a real approval lands, so the launch itself was not signed. ${(plan.buys || []).length} wallet buys run only after a real launch lands.`);
      return null;
    }
    if (plan.params.firstBuyMinOut === null || plan.gasLimit === null) {
      plan = await finalizeFirstBuy(ctx, handle, { dev, addrs, predicted });
      finalized = true;
    }
  }

  const params = toBig(plan.params);
  const gasLimit = big(plan.gasLimit, 'gasLimit');
  if (!finalized) await assertSimulates(ctx, { factory: addrs.factory, dev, params, value, predicted });
  return { to: addrs.factory, data: L.encodeLaunch(params), value, gasLimit };
}

function launchError(err) {
  if (err && err.name === 'SendError') {
    if (err.action === 'unconfirmed') {
      return new Error(`The launch transaction ${err.hash || ''} was sent but has no receipt yet; it may still land. Press Resume: it checks again and resends the same signed transaction, never a new launch.`);
    }
    if (err.action === 'reverted') {
      return new Error(`The launch transaction ${err.hash || ''} was mined but reverted; no token was created. Press Resume to send it again, or run Preflight again.`);
    }
    if (err.maybeSent === false) return new Error(`Montra refused the launch before posting it: ${err.message} Nothing was launched.`);
    return new Error(`The launch failed: ${err.message} Press Resume to check whether it landed.`);
  }
  return err;
}

// The launch block's time is the anti-snipe window's t0 (facts §4.10). Unknown, nothing is
// timed from it: re-read a few times (a read node may not have the block yet), then fail closed.
async function launchBlockTime(ctx, blockNumber) {
  for (let i = 1; ; i += 1) {
    try {
      const b = await ctx.read.call('eth_getBlockByNumber', [blockNumber, false]);
      const t = b && b.timestamp !== undefined && b.timestamp !== null ? Number(BigInt(b.timestamp)) : NaN;
      if (Number.isSafeInteger(t) && t > 0) return t;
    } catch { /* read again below */ }
    if (i >= BLOCK_TIME_TRIES) {
      throw new Error(`The launch landed in block ${Number(BigInt(blockNumber))}, but that block's time could not be read, and the anti-snipe window is timed from it. No buy was sent; press Resume to check again.`);
    }
    await ctx.sleep(1000);
  }
}

// The receipt must show exactly the predicted token and pool, on a known Montra hook.
async function confirmLaunch(ctx, handle, { plan, sent, predicted }) {
  const { hash } = handle.get().steps.launch;
  const receipt = sent.receipt || (await ctx.read.call('eth_getTransactionReceipt', [hash]));
  if (!receipt) throw new Error(`The launch ${hash} is recorded as mined, but its receipt could not be read. Press Resume to check again; no buy was sent.`);
  if (!succeeded(receipt)) throw new Error(`The launch transaction ${hash} reverted. No buy was sent.`);
  let decoded;
  try {
    decoded = L.decodeLaunchReceipt(receipt, { factory: plan.addresses.factory, poolManager: plan.addresses.poolManager });
  } catch (err) {
    throw new Error(`The launch receipt ${hash} could not be read as a Montra launch (${err.message}). Stopping before any buy.`);
  }
  if (decoded.token !== predicted.token || decoded.poolId !== predicted.poolId) {
    throw new Error(`The launched token ${decoded.token} (pool ${decoded.poolId}) differs from the prediction ${predicted.token} (pool ${predicted.poolId}). Stopping before any buy.`);
  }
  if (!decoded.key) throw new Error('The launch receipt has no pool Initialize event, so the pool hook cannot be checked. Stopping before any buy.');
  if (L.poolIdOf(decoded.key) !== predicted.poolId) throw new Error('The pool key in the launch receipt does not hash to the launched pool. Stopping before any buy.');
  if (!(await isKnownHook(ctx.read, ctx.config.montraRegistry, decoded.key.hooks))) {
    throw new Error(`The new pool's hook ${decoded.key.hooks} is not a known Montra hook. Stopping before any buy.`);
  }
  const blockTime = await launchBlockTime(ctx, receipt.blockNumber);
  return {
    token: decoded.token, poolId: decoded.poolId, key: decoded.key, hash,
    block: Number(BigInt(receipt.blockNumber)), blockTime,
    quoteIsCurrency0: decoded.quoteIsCurrency0, feeRecipient: decoded.feeRecipient,
    firstBuyIn: decoded.firstBuyIn.toString(), firstBuyOut: decoded.firstBuyOut.toString(),
    splitter: plan.predicted.splitter || null,
  };
}

// Sign (or resend) and confirm the launch. Returns the confirmed launch, or null in a dry run.
async function launchPhase(ctx, handle, { keystore }) {
  const plan = handle.get().data.plan;
  if (!plan || !plan.predicted || !plan.predicted.token || !plan.predicted.poolId) throw missing('predicted');
  const predicted = { token: getAddress(plan.predicted.token), poolId: plan.predicted.poolId };
  const dev = devSigner(keystore, plan);
  const prior = handle.get().steps.launch;
  if (prior && prior.status === 'dropped') {
    throw new Error(`The launch transaction ${prior.hash} was marked dropped by a later job's check; this job will not sign another launch. Check the dev wallet's transactions, then run Preflight again.`);
  }

  // Bytes that may be on the wire (or a launch already mined) are resent or read back, never
  // re-signed and never re-checked against a newer state: a duplicate can only revert.
  let tx = {};
  if (mayBePosted(prior)) {
    handle.log('Resuming the launch: checking it and resending the same signed transaction, never a new one.');
  } else {
    tx = await prepareLaunch(ctx, handle, { dev, predicted });
    if (!tx) return null;
  }

  let sent;
  try {
    sent = await runStep(ctx, handle, 'launch', {
      wallet: dev, kind: 'launch', priority: 0, tx,
      reconcile: async () => ((await ctx.read.call('eth_getCode', [predicted.token, 'latest'])) !== '0x' ? 'landed' : 'absent'),
    });
  } catch (err) {
    throw launchError(err);
  }
  if (sent && sent.dropped) throw new Error('The launch transaction was dropped; this job will not sign another launch. Run Preflight again.');
  if (sent && sent.dryRun) {
    handle.update((j) => { j.data.result = { launch: null, buys: [], teamPct: null, dryRun: true }; });
    handle.log(`DRY RUN: the launch was signed, not sent. ${(plan.buys || []).length} wallet buys run only after a real launch lands.`);
    return null;
  }

  const launch = await confirmLaunch(ctx, handle, { plan, sent, predicted });
  handle.update((j) => { j.data.result = { launch, buys: [], teamPct: null, dryRun: false }; });
  handle.log(`Launched ${launch.token} (pool ${launch.poolId}) in block ${launch.block}.`);
  return launch;
}

function recordHistory(handle, history, plan, launch) {
  if (!history || handle.get().data.historyRecorded) return;
  try {
    const p = plan.params || {};
    history.record({
      plan: {
        dryRun: false, predicted: plan.predicted, salt: plan.salt,
        params: { name: p.name, symbol: p.symbol, metadataURI: p.metadataURI, supply: p.supply, feeRecipients: p.feeRecipients, feeShares: p.feeShares },
        row: { configId: plan.row.id, quote: plan.quote.address, quoteSymbol: plan.quote.symbol },
        firstBuyAmount: plan.firstBuy ? plan.firstBuy.amountIn : null,
        walletBuyTotal: (plan.buys || []).reduce((a, b) => a + BigInt(b.amountIn), 0n).toString(),
      },
      result: {
        token: launch.token, poolId: launch.poolId, splitter: launch.splitter, firstBuyOut: launch.firstBuyOut,
        launch: { hash: launch.hash, block: launch.block, blockTime: launch.blockTime, status: 'mined' }, buys: [],
      },
    });
  } catch (err) {
    handle.log(`Could not write the launch to history: ${err.message}`);
  }
  handle.update((j) => { j.data.historyRecorded = true; });
}

// Waits out the anti-snipe window and returns its end (0 when there is none). A buy pays the
// plain pool fee from block.timestamp >= earlyBuyFeeUntil (docs 1008, 1014, 1022, 1434). With a
// planned window, the end is at least the launch block time + the window, whatever a lagging
// read node says, and a zero lens schedule means "not visible yet", never "no window".
async function waitOutWindow(ctx, handle, plan, launch) {
  const sleep = pauser(ctx, handle, 'Stopped during the anti-snipe window; press Resume to wait it out and buy.');
  let notBefore = 0;
  if (plan.window) {
    const seconds = plan.window.seconds;
    if (!Number.isSafeInteger(seconds) || seconds <= 0) throw missing('window.seconds');
    if (!Number.isSafeInteger(launch.blockTime) || launch.blockTime <= 0) {
      throw new Error('The launch block time is unknown, and the anti-snipe window is timed from it. No buy was sent; press Resume to check again.');
    }
    notBefore = launch.blockTime + seconds;
  }
  let end;
  try {
    end = await waitForWindowEnd({
      rpc: ctx.read, lens: plan.addresses.lens, hook: launch.key.hooks, poolId: launch.poolId, sleep,
      notBefore, expectWindow: Boolean(plan.window),
      onTick: (s) => handle.update((j) => { j.data.windowRemaining = s; }),
    });
  } catch (err) {
    if (err && err.stopped) throw err;
    throw new Error(`${err.message} No buy was sent; press Resume to check again.`);
  }
  if (plan.window || handle.get().data.windowRemaining != null) handle.update((j) => { j.data.windowRemaining = 0; });
  return end;
}

// The latest block, refusing one from before `end`: a lagging node can still answer from inside
// the window after another has shown its end. Quotes at such a block carry the window's fee.
async function pinAfter(ctx, handle, end) {
  const sleep = pauser(ctx, handle, 'Stopped before the wallet buys; press Resume to buy.');
  for (let i = 1; ; i += 1) {
    const block = await latestBlock(ctx.read);
    if (block.timestamp >= end) return block;
    if (i >= MAX_PINS) throw new Error(`The latest block (time ${block.timestamp}) is still before the anti-snipe window's end (${end}). No buy was sent; press Resume.`);
    await sleep(1000);
  }
}

// The pool as the lens sees it, and every pending buy priced at one pinned block after the end.
async function priceBurst(ctx, handle, { plan, launch, toBuy, windowEnd }) {
  const view = await T.tokenView(ctx.read, plan.addresses.lens, launch.token);
  if (L.poolIdOf(view.key) !== launch.poolId) throw new Error(`Montra's lens reports a different pool for ${launch.token} than the launch created. No buy was sent.`);
  if (view.quote !== getAddress(plan.quote.address)) throw new Error(`Montra's lens reports quote ${view.quote} for ${launch.token}, not ${plan.quote.address}. No buy was sent.`);
  // The pool's own record of its window end, as the node that served it sees it.
  const end = Math.max(windowEnd, Number(view.raw.config.earlyBuyFeeUntil || 0));
  if (!toBuy.length) return { view, minOuts: new Map(), deadline: null, end };
  const block = await pinAfter(ctx, handle, end);
  const blockTag = toQuantity(block.number);
  const quotes = await T.planBurst(ctx.read, plan.addresses.router, {
    key: view.key, zeroForOne: T.buyDirection(view.quoteIsCurrency0), amounts: toBuy.map((b) => b.amountIn),
    slippageBps: Number(slippageOf(plan)), blockTag,
  });
  if (quotes.length !== toBuy.length || quotes.some((q) => q.blockTag !== blockTag)) throw new Error('The wallet buys were not all priced at one block. No buy was sent.');
  return { view, minOuts: new Map(toBuy.map((b, k) => [b.walletId, quotes[k].minOut])), deadline: block.timestamp + BUY_DEADLINE_S, end };
}

async function withRetries(ctx, fn) {
  for (let i = 1; ; i += 1) {
    try {
      return await fn();
    } catch (err) {
      if ((err && err.stopped) || i >= PRICING_TRIES) throw err;
      await ctx.sleep(1000);
    }
  }
}

// A receipt for the step's recorded hash is the chain's word: record it, so nothing re-buys.
async function recordLanded(ctx, handle, key) {
  const s = handle.get().steps[key];
  if (!s || !s.hash) return null;
  const receipt = await ctx.read.call('eth_getTransactionReceipt', [s.hash]);
  if (!receipt) return null;
  const status = succeeded(receipt) ? 'mined' : 'reverted';
  handle.update((j) => {
    const cur = j.steps[key];
    if (cur && cur.hash === s.hash) { cur.status = status; cur.blockNumber = Number(BigInt(receipt.blockNumber ?? 0)); }
  });
  return status;
}

// `entered()` lets the next wallet's buy start: called on this buy's first 'signed' record, on a
// resend or a skip, and (by runBuys) on any throw. `end` is the window end a re-quote must clear.
async function buyOne(ctx, handle, { keystore, plan, launch, view, b, minOut, deadline, end = 0, entered = () => {} }) {
  if (handle.shouldStop()) return { skipped: true };
  const wallet = keystore.signer(b.walletId);
  if (!sameAddress(wallet.address, b.address)) throw new Error(`Wallet ${b.walletId} no longer has the address ${b.address} the plan was made for; not buying from it.`);
  const key = `buy:${b.walletId}`;
  const slip = slippageOf(plan);
  const build = (min, dl) => {
    if (!(min > 0n)) throw new Error(`The buy for wallet ${b.walletId} would have a minimum output of 0 tokens; not buying without slippage protection.`);
    return { ...T.buildBuy({ router: plan.addresses.router, key: view.key, quoteIsCurrency0: view.quoteIsCurrency0, quote: plan.quote.address, amountIn: b.amountIn, minOut: min, recipient: wallet.address, deadline: dl }), gasLimit: T.GAS.swapCap };
  };

  // A step refused, or expired (past its deadline with no receipt), in an earlier run is
  // re-signed only if its hash never landed.
  const before = handle.get().steps[key];
  if (before && (before.status === 'refused' || before.status === 'expired')) await recordLanded(ctx, handle, key);

  const now = handle.get().steps[key];
  if (!(now && now.status === 'mined')) {
    // Entry order matters only for a fresh signature, whose minimum assumes the buys before it.
    if (mayBePosted(now)) entered();
    // Released on the next turn of the event loop, so the sender's own continuation (which
    // takes the scheduler slot right after this record) has run before the next buy starts.
    const onPersist = (rec) => { if (rec.status === 'signed') setImmediate(entered); };
    let out;
    const resending = mayBePosted(now);
    try {
      // Bytes that may be on the wire are resent as they are; only a fresh send is built.
      out = await runStep(ctx, handle, key, { wallet, kind: 'trade', priority: 0, tx: resending ? {} : build(minOut, deadline), deadline: resending ? undefined : deadline, onPersist });
    } catch (err) {
      // Re-quote and re-sign only a stale minimum or deadline, only when nothing may have been
      // posted, and only when the recorded hash has no receipt. Or bytes resent that Montra ran
      // past their deadline (Expired) with no receipt: they can only revert (pending.js).
      const stale = Boolean(err && err.revert && RETRY_REVERTS.has(err.revert.name) && err.maybeSent === false);
      if (!stale && !(resending && (await expiredOnResend(ctx, handle, key, now, err)))) throw err;
      const landed = await recordLanded(ctx, handle, key);
      if (landed === 'mined') throw new Error(`The earlier buy for wallet ${b.walletId} already landed; not buying twice.`);
      if (landed === 'reverted') throw new Error(`The earlier buy for wallet ${b.walletId} was mined but reverted; press Resume to buy again.`);
      clearStep(handle, key);
      // The quote and the deadline both come from one latest block, pinned after the window end.
      const block = await pinAfter(ctx, handle, end);
      const fresh = await T.quoteExactIn(ctx.read, plan.addresses.router, { key: view.key, zeroForOne: T.buyDirection(view.quoteIsCurrency0), amountIn: b.amountIn, blockTag: toQuantity(block.number) });
      const tx = build((fresh * (10000n - slip)) / 10000n, block.timestamp + BUY_DEADLINE_S);
      handle.log(stale
        ? `Wallet ${b.walletId}: the buy was refused (${err.revert.name}); re-quoted at the latest block and re-signed once.`
        : `Wallet ${b.walletId}: Montra ran the buy ${now.hash} past its deadline (Expired) and it has no receipt; it can only revert, so it was re-quoted at the latest block and re-signed once.`);
      out = await runStep(ctx, handle, key, { wallet, kind: 'trade', priority: 0, tx, deadline: block.timestamp + BUY_DEADLINE_S });
    }
    if (out && out.dropped) {
      handle.log(`Wallet ${b.walletId}: the buy was dropped by a later job's check; it is not sent again.`);
      return { dropped: true };
    }
  }
  entered(); // the buy is done (or was mined already): the next wallet need not wait for this approval

  if (!plan.approveAfterBuy || handle.shouldStop()) return { bought: true };
  try {
    await runStep(ctx, handle, `approve:${b.walletId}`, { wallet, kind: 'approval', tx: { ...T.buildApprove({ token: launch.token, spender: plan.addresses.router }), gasLimit: T.GAS.approve } });
  } catch (err) {
    throw new Error(`The buy landed, but its sell approval failed: ${err.message}`);
  }
  return { bought: true };
}

async function summarize(ctx, handle, { plan, launch, work, outcomes, supply }) {
  const holders = [plan.dev.address, ...plan.buys.map((b) => b.address)];
  let bals = null;
  try {
    bals = (await callMany(ctx.read, holders.map((a) => ({ to: launch.token, iface: ERC20, fn: 'balanceOf', args: [a] })))).map((r) => BigInt(r[0]));
  } catch (err) {
    handle.log(`Could not read the token balances for the summary: ${err.message}`);
  }
  handle.update((j) => {
    j.data.result.buys = plan.buys.map((b, i) => {
      const s = j.steps[`buy:${b.walletId}`] || {};
      const a = j.steps[`approve:${b.walletId}`];
      const k = work.findIndex((w) => w.walletId === b.walletId);
      const o = k >= 0 ? outcomes[k] : null;
      const failed = Boolean(o && o.status === 'rejected');
      // 'unconfirmed': its signed bytes are on record and may still land; Resume resends them.
      const status = s.status === 'mined' ? 'mined' : failed ? (mayBePosted(s) ? 'unconfirmed' : 'failed') : s.status === 'dropped' ? 'dropped' : 'skipped';
      const tokens = bals ? bals[i + 1] : null;
      return {
        walletId: b.walletId, address: b.address, status, hash: s.hash || null, approval: a ? a.status : null,
        tokens: tokens === null ? null : tokens.toString(), pctOfSupply: tokens === null ? null : pctOfSupply(tokens, supply),
        error: failed ? o.reason.message : status === 'dropped' ? 'The buy was dropped by a later job\'s check; it is not sent again.' : null,
      };
    });
    j.data.result.teamPct = bals ? pctOfSupply(bals.reduce((x, y) => x + y, 0n), supply) : null;
  });
}

async function runBuys(ctx, handle, { keystore, plan, launch, windowEnd = 0 }) {
  const supply = big(plan.supply, 'supply');
  slippageOf(plan);
  const buys = (plan.buys || []).map((b, k) => ({ walletId: b.walletId, address: b.address, amountIn: big(b.amountIn, `buys[${k}].amountIn`) }));
  // A buy left in flight past its deadline, with no receipt, can only revert: marked expired
  // (checked twice, 15 s apart), it is priced with the rest and re-signed like a refused one.
  await expireDeadTrades(ctx, handle, buys.map((b) => `buy:${b.walletId}`));
  const stepOf = (key) => handle.get().steps[key];
  const settled = (s) => Boolean(s && (s.status === 'mined' || s.status === 'dropped'));
  const toBuy = buys.filter((b) => !settled(stepOf(`buy:${b.walletId}`)));
  const toApprove = plan.approveAfterBuy ? buys.filter((b) => (stepOf(`buy:${b.walletId}`) || {}).status === 'mined' && !settled(stepOf(`approve:${b.walletId}`))) : [];
  const work = buys.filter((b) => toBuy.includes(b) || toApprove.includes(b));

  let priced = { view: null, minOuts: new Map(), deadline: null, end: windowEnd };
  if (work.length) priced = await withRetries(ctx, () => priceBurst(ctx, handle, { plan, launch, toBuy, windowEnd }));
  // Buys enter the sender in plan order, the order their cumulative minimums assume: buy k+1
  // starts only once buy k is signed. The sender stores 'signed' immediately before it takes its
  // scheduler slot, and the scheduler is FIFO within a priority. A wallet that throws, is
  // skipped, or only has its approval left lets the next one in at once.
  let gate = Promise.resolve();
  const outcomes = await Promise.allSettled(work.map((b) => {
    const prev = gate;
    let entered;
    gate = new Promise((resolve) => { entered = resolve; });
    return (async () => {
      try {
        await prev;
        return await buyOne(ctx, handle, {
          keystore, plan, launch, view: priced.view, b, minOut: priced.minOuts.get(b.walletId), deadline: priced.deadline, end: priced.end, entered,
        });
      } finally {
        entered();
      }
    })();
  }));
  await summarize(ctx, handle, { plan, launch, work, outcomes, supply });
  const failed = outcomes.filter((o) => o.status === 'rejected').length;
  if (failed) throw new Error(`${failed} of ${work.length} wallets did not finish their buy or sell approval; see each wallet's error. Resume retries only those.`);
}

/**
 * The launch job. job.data.plan is the Preflight plan (every bigint a decimal string).
 * Writes job.data.result = { launch: { token, poolId, key, block, firstBuyOut, … } | null,
 * buys: [{ walletId, status, tokens, pctOfSupply, error, … }], teamPct, dryRun } and
 * job.data.windowRemaining while an anti-snipe window runs.
 */
async function runLaunch(ctx, handle, { keystore, history }) {
  let launch = (handle.get().data.result || {}).launch || null;
  if (!launch) {
    launch = await launchPhase(ctx, handle, { keystore });
    if (!launch) return; // dry run
  }
  const plan = handle.get().data.plan;
  recordHistory(handle, history, plan, launch);
  if (!plan.buys || !plan.buys.length) {
    await summarize(ctx, handle, { plan: { ...plan, buys: [] }, launch, work: [], outcomes: [], supply: big(plan.supply, 'supply') });
    return;
  }
  if (handle.shouldStop()) return;
  const windowEnd = await waitOutWindow(ctx, handle, plan, launch);
  if (handle.shouldStop()) return;
  await runBuys(ctx, handle, { keystore, plan, launch, windowEnd });
}

module.exports = { runLaunch, assertUnchanged, toBig, BUY_DEADLINE_S };
