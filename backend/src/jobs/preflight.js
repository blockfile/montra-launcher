'use strict';
// Preflight (design §4): every live read, prediction, quote and simulation a launch needs,
// returned as the plan the operator approves. It never signs and never sends; the launch
// job (Task 18) sends exactly what the plan says.
const { getAddress } = require('ethers');
const { FACTORY, ERC20, HYPE } = require('../montra/abi');
const { callMany, latestBlock } = require('../montra/call');
const { findRow, getModuleSet } = require('../montra/rows');
const L = require('../montra/launch');
const { feeFieldsFromBase } = require('../send/fees');
const { GAS } = require('../montra/trade');
const { validateLaunchInput } = require('../../../shared/inputLimits');
const { HOLDERS, routeFor, validateFeeRoute, locksFee } = require('../../../shared/feeRoute');
const { parseUnits, formatUnits } = require('../../../shared/units');
const { pctOfSupply, capFirstBuyTokens } = require('../../../shared/supplyShare');

const INPUT_KEYS = ['name', 'symbol', 'description', 'socials', 'logoURI', 'supplyTokens', 'quote', 'tierPct', 'windowSec', 'feeRoute', 'firstBuy', 'buys', 'slippageBps', 'approveAfterBuy'];
const LINK_KEYS = ['telegram', 'twitter', 'discord', 'website'];
// Montra's site strips these from name, symbol and description (implementation-facts.md §6.2).
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;
const MAX_URI_BYTES = 512; // logo and metadataURI (facts §6.2)
// Fee recipients at or below this are precompiles or reserved: no code, but no key either.
const LAST_RESERVED = 0xffffn;
const MAX_SLIPPAGE_BPS = 5000;

const blank = (v) => v === undefined || v === null || v === '';
const sum = (xs) => xs.reduce((a, b) => a + b, 0n);
const toJson = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x)));
const hype = (wei) => formatUnits(wei, 18, 18);
const walletName = (w) => (w.label ? `"${w.label}" (${w.address})` : w.address);

// The keys preflight reads, and nothing else: what the route stores as the job's input.
function pickInput(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const k of INPUT_KEYS) if (raw[k] !== undefined) out[k] = raw[k];
  return out;
}

// Untrusted JSON → typed input. Every problem is one sentence in `fail`, never a throw.
function readInput(raw, fail, config) {
  const i = pickInput(raw);
  const text = (k, label) => {
    if (blank(i[k])) return '';
    if (typeof i[k] === 'string') return i[k];
    fail(`${label} must be text.`);
    return '';
  };
  const decimal = (v, label) => {
    if (blank(v)) return '';
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) return String(v).trim();
    fail(`${label} must be a number.`);
    return '';
  };
  const whole = (v, message, { min, max, fallback }) => {
    const n = blank(v) ? fallback : Number(v);
    if (Number.isInteger(n) && n >= min && n <= max) return n;
    fail(message);
    return null;
  };
  const clean = (s) => s.replace(BIDI_CONTROLS, '').trim();

  const socials = {};
  if (!blank(i.socials) && (typeof i.socials !== 'object' || Array.isArray(i.socials))) fail('The links must be an object.');
  else {
    for (const k of LINK_KEYS) {
      const v = (i.socials || {})[k];
      if (blank(v)) continue;
      if (typeof v !== 'string') fail(`The ${k} link must be text.`);
      else if (v.trim()) socials[k] = v.trim();
    }
  }

  let buys = [];
  if (!blank(i.buys) && !Array.isArray(i.buys)) fail('The wallet buys must be a list.');
  else {
    (i.buys || []).forEach((b, k) => {
      if (b && typeof b === 'object') buys.push({ walletId: b.walletId, amount: decimal(b.amount, `Wallet buy ${k + 1}`) });
      else fail(`Wallet buy ${k + 1} is not valid.`);
    });
  }

  let approveAfterBuy = true;
  if (!blank(i.approveAfterBuy)) {
    if (typeof i.approveAfterBuy === 'boolean') approveAfterBuy = i.approveAfterBuy;
    else fail('"Approve for selling after each buy" must be on or off.');
  }

  let quote = HYPE;
  if (!blank(i.quote)) {
    if (typeof i.quote === 'string') quote = i.quote;
    else { fail('The quote asset must be an address.'); quote = null; }
  }

  const tier = Number(i.tierPct);
  const tierPct = !blank(i.tierPct) && Number.isFinite(tier) && tier > 0 ? tier : null;
  if (tierPct === null) fail('Choose a fee tier.');

  return {
    name: clean(text('name', 'The name')),
    symbol: clean(text('symbol', 'The symbol')),
    description: clean(text('description', 'The description')),
    socials,
    logoURI: text('logoURI', 'The logo').trim(),
    supplyTokens: decimal(i.supplyTokens, 'The supply'),
    quote,
    tierPct,
    windowSec: whole(i.windowSec, 'The anti-snipe window must be a whole number of seconds.', { min: 0, max: 1e9, fallback: 0 }),
    feeRoute: blank(i.feeRoute) ? { kind: 'dev' } : i.feeRoute,
    firstBuy: decimal(i.firstBuy, 'The first buy'),
    buys,
    slippageBps: whole(i.slippageBps, `Slippage must be a whole number of basis points from 0 to ${MAX_SLIPPAGE_BPS.toLocaleString('en-US')}.`, { min: 0, max: MAX_SLIPPAGE_BPS, fallback: config.defaultSlippageBps }),
    approveAfterBuy,
  };
}

function parseAmount(text, decimals, label, fail) {
  if (!text) return 0n;
  try { return parseUnits(text, decimals); } catch (err) { fail(`${label}: ${err.message}.`); return null; }
}

// Each buy names one bundle wallet, once, with an amount above zero.
function planBuys(rawBuys, bundle, decimals, fail) {
  const byId = new Map(bundle.map((w) => [w.id, w]));
  const seen = new Set();
  const out = [];
  rawBuys.forEach((b, k) => {
    const w = typeof b.walletId === 'string' ? byId.get(b.walletId) : undefined;
    if (!w) { fail(`${blank(b.walletId) ? `Wallet buy ${k + 1}` : b.walletId} is not one of your bundle wallets.`); return; }
    if (seen.has(w.id)) { fail(`Wallet ${walletName(w)} is listed twice.`); return; }
    seen.add(w.id);
    const amountIn = parseAmount(b.amount, decimals, `Wallet ${walletName(w)}`, fail);
    if (amountIn === null) return;
    if (amountIn === 0n) { fail(`Wallet ${walletName(w)} has no buy amount.`); return; }
    out.push({ walletId: w.id, address: getAddress(w.address), label: w.label, amountIn });
  });
  return out;
}

// Every address Montra's own contracts live at, for the fee-route check.
function systemAddresses(addrs, mods, registry, quote) {
  const set = new Set();
  const add = (a) => { try { if (a) set.add(getAddress(a)); } catch { /* not an address */ } };
  for (const v of Object.values(addrs)) (Array.isArray(v) ? v : [v]).forEach(add);
  [mods.hook, mods.tokenMaster, mods.splitterMaster, registry].forEach(add);
  if (quote !== HYPE) add(quote);
  return set;
}

// Non-eth_call reads, batched within Montra's 50-call cap; any failed item throws.
async function reads(rpc, requests) {
  const out = [];
  for (let i = 0; i < requests.length; i += 50) {
    for (const r of await rpc.batch(requests.slice(i, i + 50))) {
      if (r.error) throw r.error;
      out.push(r.result);
    }
  }
  return out;
}

// simulateLaunch wraps transport errors too, with revert undefined: only a decoded revert
// is the contract talking. Anything else means Montra's answer never arrived.
function simFailure(err) {
  if (err && err.revert) {
    const { name } = err.revert;
    return err.message === `Reverted: ${name}` ? `Montra's simulation of this launch reverted with ${name}.` : `Montra's simulation of this launch reverted with ${name}: ${err.message}`;
  }
  return `Could not reach Montra to simulate the launch: ${err && err.message}`;
}

function emptyPlan(errors, warnings) {
  return {
    ok: false, errors, warnings,
    row: null, addresses: null, launchFee: null, quote: null, dev: null,
    salt: null, params: null, value: null, gasLimit: null, maxFeePerGas: null,
    predicted: null, locksFee: false, firstBuy: null, supply: null,
    buys: [], teamPct: null, needsFactoryApproval: false, window: null,
    slippageBps: null, approveAfterBuy: true, cost: null, etaSeconds: null,
  };
}

async function preflight(ctx, { keystore, input: raw }) {
  const errors = [];
  const warnings = [];
  const fail = (msg) => { errors.push(msg); };
  const plan = emptyPlan(errors, warnings);
  const done = () => { plan.ok = errors.length === 0; return toJson(plan); };

  // 1. Input (shared validators, the same code the form runs).
  const input = readInput(raw, fail, ctx.config);
  errors.push(...validateLaunchInput(input));
  let route = null;
  try { route = routeFor(input.feeRoute); } catch (err) { fail(`The fee route is not valid (${err.message}).`); }
  if (route) errors.push(...validateFeeRoute(route));
  if (!input.logoURI) fail('Upload a logo first.');
  else if (!/^ipfs:\/\/\S+$/.test(input.logoURI)) fail('The logo must be the ipfs:// URI the logo upload returned.');
  else if (Buffer.byteLength(input.logoURI, 'utf8') > MAX_URI_BYTES) fail(`The logo URI may be at most ${MAX_URI_BYTES} bytes.`);
  plan.slippageBps = input.slippageBps;
  plan.approveAfterBuy = input.approveAfterBuy;
  if (route && !errors.length) plan.locksFee = locksFee(route);

  // 2. Live state, all fresh.
  const addrs = await ctx.montra.addresses({ fresh: true });
  const menu = await ctx.montra.menu({ fresh: true });
  const quotes = await ctx.montra.quotes({ fresh: true });
  let quoteAddr = null;
  if (input.quote !== null) {
    try { quoteAddr = getAddress(input.quote); } catch { fail('The quote asset is not a valid address.'); }
  }
  const quote = quoteAddr ? quotes.find((q) => getAddress(q.address) === quoteAddr) : null;
  if (quoteAddr && !quote) fail(`${quoteAddr} is not an enabled quote asset on Montra.`);
  let row = null;
  if (quoteAddr && input.tierPct !== null && input.windowSec !== null) {
    try {
      row = findRow(menu, { quote: quoteAddr, tierPct: input.tierPct, windowSec: input.windowSec });
      if (!row) fail(`Montra has no enabled launch row for ${quote ? quote.symbol : quoteAddr}, ${input.tierPct}% and ${input.windowSec ? `a ${input.windowSec} s` : 'no'} anti-snipe window.`);
    } catch (err) { fail(err.message); } // several rows match: findRow refuses to guess, and so do we
  }
  const [[enabled], [launchFee]] = await callMany(ctx.read, [
    { to: addrs.factory, iface: FACTORY, fn: 'launchEnabled' },
    { to: addrs.factory, iface: FACTORY, fn: 'launchFee' },
  ]);
  if (!enabled) fail('Montra has launches switched off right now.');
  const health = await ctx.rpcHealth();
  const sends = health && health.sends;
  if (!health || !health.ok || !sends || sends.enabled !== true || sends.reason) {
    fail(`The Montra RPC is not accepting sends right now (${(sends && sends.reason) || (health && health.reason) || 'sends are switched off'}).`);
  }
  const block = await latestBlock(ctx.read);
  if (block.baseFeePerGas <= 0n) fail('The latest Elysium block has no base fee; refusing to plan gas without one.');
  const { maxFeePerGas } = feeFieldsFromBase(block.baseFeePerGas);
  plan.launchFee = launchFee;
  plan.maxFeePerGas = maxFeePerGas;
  if (quote) plan.quote = { address: getAddress(quote.address), symbol: quote.symbol, decimals: Number(quote.decimals) };
  if (row) {
    plan.row = row;
    plan.window = row.window ? { seconds: row.window.seconds } : null;
  }
  if (errors.length) return done();

  const isHype = plan.quote.address === HYPE;
  const sym = plan.quote.symbol;
  const units = (v) => formatUnits(v, plan.quote.decimals, plan.quote.decimals);
  const mods = await getModuleSet(ctx.read, addrs.factory, row.moduleSetId);
  plan.addresses = { factory: addrs.factory, router: addrs.router, lens: addrs.lens, poolManager: addrs.poolManager, hook: mods.hook, registry: getAddress(ctx.config.montraRegistry) };

  // The supply the token is minted with, in wei: the row's own, or the operator's whole tokens.
  // Passed explicitly in the params (as Montra's site does), so plan.supply is what is minted.
  const supply = input.supplyTokens ? BigInt(input.supplyTokens) * 10n ** 18n : row.baseSupply;
  if (supply <= 0n) { fail(`Montra's row ${row.id} has no base supply; enter a supply.`); return done(); }
  plan.supply = supply;

  // Amounts, in the quote's decimals, and the wallets.
  const firstBuy = parseAmount(input.firstBuy, plan.quote.decimals, 'The first buy', fail);
  let dev;
  let bundle;
  try { dev = keystore.devWallet(); bundle = keystore.bundleWallets(); } catch (err) { fail(`The dev wallet is not ready: ${err.message}.`); return done(); }
  const buys = planBuys(input.buys, bundle, plan.quote.decimals, fail);
  if (errors.length) return done();

  // 3. The dev wallet: a plain EOA (no code, so no EIP-7702 delegation either), its nonce, its balance.
  const devAddress = getAddress(dev.address);
  const [devCode, devNonce, devHype] = await reads(ctx.read, [
    { method: 'eth_getCode', params: [devAddress, 'latest'] },
    { method: 'eth_getTransactionCount', params: [devAddress, 'pending'] },
    { method: 'eth_getBalance', params: [devAddress, 'latest'] },
  ]);
  plan.dev = { walletId: dev.id, address: devAddress, nonce: Number(BigInt(devNonce)) };
  if (devCode !== '0x') {
    fail(String(devCode).toLowerCase().startsWith('0xef0100')
      ? `The dev wallet ${devAddress} is delegated to a contract (EIP-7702). Montra launches only from a plain wallet; clear the delegation or use another dev wallet.`
      : `The dev wallet ${devAddress} has contract code. Montra launches only from a plain wallet.`);
  }
  const devBalance = BigInt(devHype);

  // 4. Server-only fee-route checks: every recipient but HOLDERS is a plain address (no code),
  //    not a precompile, and not one of Montra's own contracts.
  const recipients = [];
  const system = systemAddresses(addrs, mods, ctx.config.montraRegistry, plan.quote.address);
  const toCodeCheck = [];
  for (const r of route.recipients) {
    if (String(r).toLowerCase() === HOLDERS) { recipients.push(getAddress(HOLDERS)); continue; }
    let a;
    try { a = getAddress(r); } catch { fail(`${r} is not a valid address: its capital letters do not match its checksum.`); continue; }
    recipients.push(a);
    if (system.has(a)) fail(`${a} is a Montra system contract and cannot receive fees.`);
    else if (BigInt(a) <= LAST_RESERVED) fail(`${a} is a reserved system address (a precompile); fees sent there would be lost.`);
    else toCodeCheck.push(a);
  }
  const codes = await reads(ctx.read, toCodeCheck.map((a) => ({ method: 'eth_getCode', params: [a, 'latest'] })));
  codes.forEach((c, k) => { if (c !== '0x') fail(`The fee recipient ${toCodeCheck[k]} has code (it is a contract). Fees can go only to a plain wallet, or to holders.`); });
  if (errors.length) return done();

  // 5. The metadata document. Its URI is a content hash, so a repeated preflight gets the same one.
  //    This is preflight's only outside write, so it runs only once everything above passed.
  let metadataURI;
  try {
    const s = input.socials;
    ({ uri: metadataURI } = await ctx.metadata.uploadDocument({
      name: input.name, symbol: input.symbol, description: input.description, image: input.logoURI,
      website: s.website, twitter: s.twitter, telegram: s.telegram, discord: s.discord,
    }));
  } catch (err) {
    fail(`Montra did not store the token details: ${err.message}`);
    return done();
  }

  // 6. Salt, both token predictions (they must agree), pool key and id, the splitter, no code at the token.
  const salt = L.newSalt();
  plan.salt = salt;
  const token = L.predictTokenLocal({ factory: addrs.factory, sender: devAddress, salt, tokenMaster: mods.tokenMaster });
  const onChainToken = await L.predictTokenOnChain(ctx.read, addrs.factory, { sender: devAddress, salt, configId: row.id });
  if (onChainToken !== token) {
    fail(`The token address predicted locally (${token}) and by Montra's factory (${onChainToken}) differ; refusing to launch on a disagreement.`);
    return done();
  }
  const key = L.poolKeyFor({ quote: plan.quote.address, token, hook: mods.hook });
  const poolId = L.poolIdOf(key);
  let splitter = null;
  if (recipients.length >= 2) {
    const local = L.predictSplitterLocal({ factory: addrs.factory, splitterMaster: mods.splitterMaster, poolId });
    const onChain = await L.predictSplitterOnChain(ctx.read, addrs.factory, { configId: row.id, poolId });
    if (local !== onChain) {
      fail(`The fee splitter predicted locally (${local}) and by Montra's factory (${onChain}) differ; refusing to launch on a disagreement.`);
      return done();
    }
    splitter = local;
  }
  const tokenCode = await ctx.read.call('eth_getCode', [token, 'latest']);
  if (tokenCode !== '0x') {
    fail(`The predicted token address ${token} already has code. Run Preflight again for a new salt.`);
    return done();
  }
  plan.predicted = { token, poolId, key, splitter };

  const paramsFor = (firstBuyAmount, firstBuyMinOut) => L.buildLaunchParams({
    name: input.name, symbol: input.symbol, metadataURI, logoURI: input.logoURI, description: input.description, socials: input.socials,
    configId: row.id, supply, salt, feeRecipients: recipients, feeShares: route.shares, firstBuyAmount, firstBuyMinOut,
  });
  const valueFor = (amount) => L.launchValue({ quote: plan.quote.address, launchFee, firstBuyAmount: amount });
  const launchOpts = (amount, minOut) => ({ factory: addrs.factory, from: devAddress, params: paramsFor(amount, minOut), value: valueFor(amount) });
  const value = valueFor(firstBuy);
  plan.value = value;

  // 7. The first buy. Montra's node checks the value against the balance even in eth_call, and an
  //    ERC-20 first buy is pulled from the dev wallet, so each must be in place before it can be quoted.
  let devQuote = 0n;
  let devAllowance = 0n;
  if (!isHype) {
    const [[bal], [allowance]] = await callMany(ctx.read, [
      { to: plan.quote.address, iface: ERC20, fn: 'balanceOf', args: [devAddress] },
      { to: plan.quote.address, iface: ERC20, fn: 'allowance', args: [devAddress, addrs.factory] },
    ]);
    devQuote = bal;
    devAllowance = allowance;
  }
  let canSimulate = true;
  let devShortReported = false;
  if (devBalance < value) {
    fail(`The dev wallet holds ${hype(devBalance)} HYPE; ${isHype && firstBuy > 0n ? 'the launch fee and the first buy need' : 'the launch fee needs'} ${hype(value)} HYPE, before gas. Fund the dev wallet.`);
    canSimulate = false;
    devShortReported = true;
  }
  if (!isHype && firstBuy > 0n) {
    if (devQuote < firstBuy) {
      fail(`The dev wallet holds ${units(devQuote)} ${sym}; the first buy needs ${units(firstBuy)} ${sym}.`);
      canSimulate = false;
    } else if (devAllowance < firstBuy) {
      plan.needsFactoryApproval = true;
      canSimulate = false;
      warnings.push(`The dev wallet's ${sym} allowance to Montra's factory (${units(devAllowance)}) is below the first buy (${units(firstBuy)}), and Montra cannot quote or simulate the launch without it. LAUNCH first sends approve(factory, ${units(firstBuy)}) from the dev wallet; the first-buy quote and its ${ctx.config.firstBuyMaxSupplyPct}% cap, the wallet-buy prices, the launch simulation and its gas are all checked after that approval lands, before the launch is sent.`);
    }
  }
  let firstOut = firstBuy === 0n ? 0n : null;
  let minOut = firstBuy === 0n ? 0n : null;
  if (canSimulate && firstBuy > 0n) {
    try {
      firstOut = await L.quoteFirstBuy(ctx.read, launchOpts(firstBuy, 0n));
      minOut = (firstOut * 99n) / 100n;
    } catch (err) {
      fail(simFailure(err));
      canSimulate = false;
    }
  }
  if (firstOut !== null && firstBuy > 0n) {
    const pct = ctx.config.firstBuyMaxSupplyPct;
    if (firstOut > capFirstBuyTokens(supply, pct)) fail(`The first buy would get ${pctOfSupply(firstOut, supply)}% of the supply, above the ${pct}% cap (FIRST_BUY_MAX_SUPPLY_PCT). Lower it.`);
  }
  plan.firstBuy = { amountIn: firstBuy, expectedOut: firstOut, minOut, pctOfSupply: firstOut === null ? null : pctOfSupply(firstOut, supply) };
  // An unknown minimum stays null, never a silent 0: the launch job must quote it first.
  plan.params = { ...paramsFor(firstBuy, minOut ?? 0n), firstBuyMinOut: minOut };

  // 8. Simulate the launch from the dev wallet with the exact value: it must return exactly the
  //    predicted (token, poolId). Then the gas limit (estimate × 1.3).
  let gasLimit = null;
  if (canSimulate) {
    const opts = launchOpts(firstBuy, minOut);
    let simulated = false;
    try {
      const sim = await L.simulateLaunch(ctx.read, opts);
      if (sim.token !== token || sim.poolId !== poolId) fail(`The launch simulation returned token ${sim.token} (pool ${sim.poolId}), not the predicted ${token}. Refusing to launch on a disagreement.`);
      else simulated = true;
    } catch (err) { fail(simFailure(err)); }
    if (simulated) {
      try { gasLimit = await L.estimateLaunchGas(ctx.read, opts); } catch (err) { fail(`Could not estimate the launch gas: ${err.message}`); }
    }
  }
  plan.gasLimit = gasLimit;
  const approveFactoryGas = plan.needsFactoryApproval ? GAS.approve * maxFeePerGas : 0n;
  if (!devShortReported && (gasLimit !== null || plan.needsFactoryApproval)) {
    const need = value + (gasLimit ?? 0n) * maxFeePerGas + approveFactoryGas;
    const detail = value > 0n ? `${hype(value)} sent with it, plus up to ${hype(need - value)} for gas` : 'all of it for gas';
    if (devBalance < need) fail(`The dev wallet holds ${hype(devBalance)} HYPE; the launch needs up to ${hype(need)} HYPE (${detail}). Fund the dev wallet.`);
  }

  // 9. Wallet buys. Each wallet pays its own buy and the gas for it (and for its sell approval).
  const gasPerBuy = (GAS.swapCap + (input.approveAfterBuy ? GAS.approve : 0n)) * maxFeePerGas;
  if (buys.length) {
    const base = await reads(ctx.read, buys.flatMap((b) => [
      { method: 'eth_getCode', params: [b.address, 'latest'] },
      { method: 'eth_getBalance', params: [b.address, 'latest'] },
    ]));
    const erc = isHype ? [] : await callMany(ctx.read, buys.flatMap((b) => [
      { to: plan.quote.address, iface: ERC20, fn: 'balanceOf', args: [b.address] },
      { to: plan.quote.address, iface: ERC20, fn: 'allowance', args: [b.address, addrs.router] },
    ]));
    buys.forEach((b, k) => {
      const name = walletName(b);
      const code = base[2 * k];
      const held = BigInt(base[2 * k + 1]);
      if (code !== '0x') fail(`Wallet ${name} has code (a contract or an EIP-7702 delegation); Montra sends only from plain wallets.`);
      if (isHype) {
        const need = b.amountIn + gasPerBuy;
        if (held < need) fail(`Wallet ${name} holds ${hype(held)} HYPE; its buy needs up to ${hype(need)} HYPE (${hype(b.amountIn)} to buy with, plus gas). Fund it on the Transfer page.`);
      } else {
        const [bal] = erc[2 * k];
        const [allowance] = erc[2 * k + 1];
        if (bal < b.amountIn) fail(`Wallet ${name} holds ${units(bal)} ${sym}; its buy needs ${units(b.amountIn)} ${sym}. Fund it on the Transfer page.`);
        if (allowance < b.amountIn) fail(`Wallet ${name} has not approved the router for ${sym} (allowance ${units(allowance)}, buy ${units(b.amountIn)}). Approve it on the Transfer page (fund with "approve the quote" on).`);
        if (held < gasPerBuy) fail(`Wallet ${name} holds ${hype(held)} HYPE; its buy needs up to ${hype(gasPerBuy)} HYPE for gas. Fund it on the Transfer page.`);
      }
    });
  }

  // Expected tokens: out_k = firstBuyOut(a + S_k) - firstBuyOut(a + S_{k-1}), each a bigger first-buy
  // probe from the dev wallet, which must hold (and on an ERC-20 row have approved) a + S_n for it.
  let outs = buys.map(() => null);
  if (buys.length && gasLimit !== null && firstOut !== null) {
    const total = firstBuy + sum(buys.map((b) => b.amountIn));
    const fundable = isHype ? devBalance >= valueFor(total) : devQuote >= total && devAllowance >= total;
    if (!fundable) {
      warnings.push(`The wallet buys are not priced in this plan. Montra prices them as a bigger first buy from the dev wallet, which would need ${isHype ? `${hype(valueFor(total))} HYPE (it holds ${hype(devBalance)})` : `${units(total)} ${sym} held and approved to the factory`}. LAUNCH prices each buy at the block it is sent.`);
    } else {
      let prev = firstOut;
      let s = 0n;
      for (let k = 0; k < buys.length; k += 1) {
        s += buys[k].amountIn;
        try {
          const q = await L.quoteFirstBuy(ctx.read, launchOpts(firstBuy + s, 0n));
          outs[k] = q - prev;
          prev = q;
        } catch (err) {
          fail(simFailure(err));
          outs = buys.map(() => null);
          break;
        }
      }
    }
  }
  if (row.window && buys.length) {
    warnings.push(`This row has a ${row.window.seconds} s anti-snipe window. The wallet buys wait until it ends, so their token amounts are estimates: anyone buying during the window moves the price first.`);
  }
  plan.buys = buys.map((b, k) => ({
    walletId: b.walletId, address: b.address, amountIn: b.amountIn,
    expectedOut: outs[k], pctOfSupply: outs[k] === null ? null : pctOfSupply(outs[k], supply), estimate: Boolean(row.window),
  }));

  // 10. Totals. cost.hype is the most the launch can spend in HYPE (every gas limit at maxFeePerGas).
  const known = firstOut !== null && outs.every((o) => o !== null);
  plan.teamPct = known ? pctOfSupply(firstOut + sum(outs), supply) : null;
  const buyTotal = sum(buys.map((b) => b.amountIn));
  plan.cost = {
    hype: gasLimit === null ? null : value + gasLimit * maxFeePerGas + approveFactoryGas + (isHype ? buyTotal : 0n) + BigInt(buys.length) * gasPerBuy,
    quote: isHype ? 0n : firstBuy + buyTotal,
  };
  plan.etaSeconds = Math.ceil(10 + (row.window ? row.window.seconds : 0) + buys.length * 3.4 * (input.approveAfterBuy ? 2 : 1));
  return done();
}

module.exports = { preflight, pickInput };
