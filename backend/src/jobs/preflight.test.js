'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getAddress, MaxUint256 } = require('ethers');
const { preflight } = require('./preflight');
const L = require('../montra/launch');
const { FACTORY, HYPE } = require('../montra/abi');
const { GAS } = require('../montra/trade');
const { RpcError } = require('../rpc/client');
const { normalizeRow } = require('../montra/rows');
const { makePreflightCtx, ADDR, MODS, REGISTRY, MONTRA, ONE, BASE_FEE, GAS_ESTIMATE, BASE_SUPPLY, ROWS, revert, cfg } = require('../../test/helpers/preflightCtx');

const DEV = { id: 'dev1', address: getAddress('0x281e57cdab271de434aed2100cb125f5df1018db'), label: 'dev', role: 'dev' };
const W1 = { id: 'w1', address: getAddress('0x62a35a19e465ea1e2edacc6a013b41fbf1775aa3'), label: 'one', role: 'bundle' };
const W2 = { id: 'w2', address: getAddress('0x66cab2813ab96757991e18b739e747f364f28dc6'), label: 'two', role: 'bundle' };
const OTHER = '0xb0b0000000000000000000000000000000000b07';
const HOLDERS = '0x0000000000000000000000000000000000000001';
const keystore = (o = {}) => ({ devWallet: () => { if (o.noDev) throw new Error('no dev wallet in the keystore — generate or import one first'); return DEV; }, bundleWallets: () => [W1, W2] });
const input = (o = {}) => ({
  name: 'Test', symbol: 'TST', description: 'A test token', socials: { twitter: 'https://x.com/t', website: 'https://t.example' },
  logoURI: 'ipfs://logo', supplyTokens: '', quote: HYPE, tierPct: 1, windowSec: 0, feeRoute: { kind: 'dev' },
  firstBuy: '1', buys: [{ walletId: 'w1', amount: '0.1' }, { walletId: 'w2', amount: '0.2' }], slippageBps: 100, approveAfterBuy: true, ...o,
});
// Concave like a real pool, so a naive per-wallet quote differs from the cumulative difference.
const K = 10n * ONE;
const CONCAVE = (x) => (x * 1000n * K) / (K + x);
const MAX_FEE = 2n * BASE_FEE;
const GAS_LIMIT = (GAS_ESTIMATE * 13n + 9n) / 10n;
const run = (ctx, o = {}, ks = keystore()) => preflight(ctx, { keystore: ks, input: input(o) });
const launchCalls = (ctx) => ctx.read.calls.filter((c) => c.method === 'eth_call' && c.params[0].data.startsWith(FACTORY.getFunction('launch').selector));
const has = (plan, re) => plan.errors.some((e) => re.test(e));

test('ok path (HYPE, 1%, no window, first buy 1, buys 0.1 / 0.2): every number is the one the chain gives', async () => {
  const ctx = makePreflightCtx({ curve: CONCAVE, launchFee: 7n });
  const plan = await run(ctx);
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.ok, true);
  assert.match(plan.salt, /^0x[0-9a-f]{64}$/);
  assert.equal(plan.params.salt, plan.salt);
  assert.equal(plan.predicted.token, L.predictTokenLocal({ factory: ADDR.factory, sender: DEV.address, salt: plan.salt, tokenMaster: MODS.tokenMaster }));
  assert.equal(plan.predicted.poolId, L.poolIdOf(plan.predicted.key));
  assert.deepEqual(plan.predicted.key, { currency0: HYPE, currency1: plan.predicted.token, fee: 0x800000, tickSpacing: 200, hooks: MODS.hook });
  assert.equal(plan.predicted.splitter, null);
  assert.equal(plan.value, (7n + ONE).toString());
  const out1 = CONCAVE(ONE);
  assert.equal(plan.firstBuy.amountIn, ONE.toString());
  assert.equal(plan.firstBuy.expectedOut, out1.toString());
  assert.equal(plan.firstBuy.minOut, ((out1 * 99n) / 100n).toString());
  assert.equal(plan.params.firstBuyAmount, ONE.toString());
  assert.equal(plan.params.firstBuyMinOut, plan.firstBuy.minOut);
  const S = [ONE / 10n, (3n * ONE) / 10n];
  const expected = [CONCAVE(ONE + S[0]) - out1, CONCAVE(ONE + S[1]) - CONCAVE(ONE + S[0])];
  assert.deepEqual(plan.buys.map((b) => b.expectedOut), expected.map(String));
  assert.notEqual(plan.buys[1].expectedOut, CONCAVE(S[1] - S[0]).toString()); // not a naive single quote
  assert.deepEqual(plan.buys.map((b) => [b.walletId, b.address, b.amountIn, b.estimate]), [['w1', W1.address, S[0].toString(), false], ['w2', W2.address, (S[1] - S[0]).toString(), false]]);
  assert.equal(plan.gasLimit, GAS_LIMIT.toString());
  assert.equal(plan.maxFeePerGas, MAX_FEE.toString());
  assert.equal(plan.needsFactoryApproval, false);
  assert.equal(plan.window, null);
  assert.equal(plan.locksFee, false);
  assert.equal(plan.slippageBps, 100);
  assert.equal(plan.approveAfterBuy, true);
  // No send of any kind: nothing on the read RPC, nothing on the sender or the send RPC.
  assert.equal(ctx.read.calls.some((c) => c.method === 'eth_sendRawTransaction'), false);
  assert.deepEqual(ctx.touchedSendSide, []);
});

test('ok path: the stored plan is JSON-safe and carries every field the launch job reads', async () => {
  const ctx = makePreflightCtx({ curve: CONCAVE, launchFee: 7n });
  const plan = await run(ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan); // no bigint left anywhere
  assert.deepEqual(plan.addresses, { factory: ADDR.factory, router: ADDR.router, lens: ADDR.lens, poolManager: ADDR.poolManager, hook: MODS.hook, registry: REGISTRY });
  assert.equal(plan.launchFee, '7');
  assert.deepEqual(plan.quote, { address: HYPE, symbol: 'HYPE', decimals: 18 });
  assert.equal(plan.row.id, 0);
  assert.equal(plan.row.totalFeePips, 10000);
  assert.equal(plan.row.baseSupply, BASE_SUPPLY.toString());
  assert.equal(plan.supply, BASE_SUPPLY.toString());
  assert.equal(plan.params.supply, BASE_SUPPLY.toString());
  assert.equal(plan.params.configId, 0);
  assert.equal(plan.params.metadataURI, 'ipfs://doc');
  assert.equal(plan.params.profile.logo, 'ipfs://logo');
  assert.deepEqual(plan.params.feeRecipients, []);
  assert.deepEqual(plan.params.permit, { deadline: '0', v: 0, r: '0x' + '00'.repeat(32), s: '0x' + '00'.repeat(32) });
  assert.deepEqual(plan.dev, { walletId: 'dev1', address: DEV.address, nonce: 3 });
  // The params re-encode to the exact calldata the simulation ran.
  const revived = { ...plan.params, supply: BigInt(plan.params.supply), firstBuyAmount: BigInt(plan.params.firstBuyAmount), firstBuyMinOut: BigInt(plan.params.firstBuyMinOut), permit: { ...plan.params.permit, deadline: 0n } };
  const sim = launchCalls(ctx).find((c) => FACTORY.decodeFunctionData('launch', c.params[0].data)[0].firstBuyMinOut !== MaxUint256);
  assert.equal(L.encodeLaunch(revived), sim.params[0].data);
  // The metadata document goes up flat, with the logo as its image.
  assert.deepEqual(ctx.uploads, [{ name: 'Test', symbol: 'TST', description: 'A test token', image: 'ipfs://logo', website: 'https://t.example', twitter: 'https://x.com/t', telegram: undefined, discord: undefined }]);
  // Shares of supply, cost and time.
  const out = [CONCAVE(ONE), CONCAVE(ONE + ONE / 10n) - CONCAVE(ONE), CONCAVE((13n * ONE) / 10n) - CONCAVE((11n * ONE) / 10n)];
  const pct = (x) => Math.round(Number((x * 1_000_000n) / BASE_SUPPLY) / 100) / 100;
  assert.equal(plan.firstBuy.pctOfSupply, pct(out[0]));
  assert.deepEqual(plan.buys.map((b) => b.pctOfSupply), [pct(out[1]), pct(out[2])]);
  assert.equal(plan.teamPct, pct(out[0] + out[1] + out[2]));
  const perBuyGas = (GAS.swapCap + GAS.approve) * MAX_FEE;
  assert.deepEqual(plan.cost, { hype: (7n + ONE + GAS_LIMIT * MAX_FEE + (3n * ONE) / 10n + 2n * perBuyGas).toString(), quote: '0' });
  assert.equal(plan.etaSeconds, Math.ceil(10 + 2 * 3.4 * 2));
});

test('an explicit supply is supplyTokens x 1e18, in the plan and in the params', async () => {
  const plan = await run(makePreflightCtx(), { supplyTokens: '2000000000' });
  assert.equal(plan.ok, true, plan.errors.join(' '));
  assert.equal(plan.supply, (2_000_000_000n * ONE).toString());
  assert.equal(plan.params.supply, plan.supply);
});

test('validation: an empty name is refused with the shared validator message, before any upload', async () => {
  const ctx = makePreflightCtx();
  const plan = await run(ctx, { name: '  ' });
  assert.equal(plan.ok, false);
  assert.ok(plan.errors.includes('The token needs a name.'), plan.errors.join(' | '));
  assert.deepEqual(ctx.uploads, []);
  assert.equal(launchCalls(ctx).length, 0);
});

test('validation: a fee route to 0x...dEaD is refused', async () => {
  const plan = await run(makePreflightCtx(), { feeRoute: { kind: 'address', address: '0x000000000000000000000000000000000000dEaD' } });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /dEaD cannot receive fees/), plan.errors.join(' | '));
});

test('validation: no logo, a non-ipfs logo and malformed fields are plain errors, never a throw', async () => {
  const p1 = await run(makePreflightCtx(), { logoURI: '' });
  assert.ok(p1.errors.includes('Upload a logo first.'));
  const p2 = await run(makePreflightCtx(), { logoURI: 'https://example.com/logo.png' });
  assert.ok(has(p2, /ipfs:\/\//));
  const p3 = await run(makePreflightCtx(), { name: 5, buys: 'all', approveAfterBuy: 'yes', feeRoute: { kind: 'split', slots: 'x' }, slippageBps: 9000, firstBuy: 'abc' });
  assert.equal(p3.ok, false);
  for (const re of [/name must be text/, /wallet buys must be a list/, /on or off/, /fee route is not valid/, /Slippage/]) assert.ok(has(p3, re), `${re} in ${p3.errors.join(' | ')}`);
  const p4 = await run(makePreflightCtx(), { firstBuy: 'abc' });
  assert.ok(has(p4, /first buy.*not a number/i), p4.errors.join(' | '));
});

test('a fee recipient that has code is refused', async () => {
  const ctx = makePreflightCtx({ code: { [getAddress(OTHER)]: '0x6080' } });
  const plan = await run(ctx, { feeRoute: { kind: 'address', address: OTHER } });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /has code/), plan.errors.join(' | '));
  assert.deepEqual(ctx.uploads, []);
});

test('the HOLDERS sentinel is not code-checked', async () => {
  const ctx = makePreflightCtx({ code: { [HOLDERS]: '0x01' } }); // would fail a code check if one ran
  const plan = await run(ctx, { feeRoute: { kind: 'holders' } });
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(ctx.read.calls.some((c) => c.method === 'eth_getCode' && getAddress(c.params[0]) === HOLDERS), false);
  assert.deepEqual(plan.params.feeRecipients, [HOLDERS]);
  assert.equal(plan.locksFee, true);
});

test('a fee recipient that is a Montra system address is refused even without code', async () => {
  const plan = await run(makePreflightCtx(), { feeRoute: { kind: 'address', address: ADDR.router } });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /Montra system contract/), plan.errors.join(' | '));
});

test('a fee recipient at a precompile address is refused', async () => {
  const plan = await run(makePreflightCtx(), { feeRoute: { kind: 'address', address: '0x0000000000000000000000000000000000000004' } });
  assert.ok(has(plan, /precompile/), plan.errors.join(' | '));
});

test('a fee recipient with a bad checksum is refused', async () => {
  const plan = await run(makePreflightCtx(), { feeRoute: { kind: 'address', address: '0xB0b0000000000000000000000000000000000b07' } });
  assert.ok(has(plan, /checksum/), plan.errors.join(' | '));
});

test('a split predicts its splitter, and the local and on-chain predictions agree', async () => {
  const plan = await run(makePreflightCtx(), { feeRoute: { kind: 'split', slots: [{ address: 'HOLDERS', share: 8000 }, { address: OTHER, share: 2000 }] } });
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(plan.predicted.splitter, L.predictSplitterLocal({ factory: ADDR.factory, splitterMaster: MODS.splitterMaster, poolId: plan.predicted.poolId }));
  assert.deepEqual(plan.params.feeRecipients, [HOLDERS, getAddress(OTHER)]);
  assert.deepEqual(plan.params.feeShares, [8000, 2000]);
  assert.equal(plan.locksFee, true);
});

test('a split whose on-chain splitter prediction differs is refused', async () => {
  const plan = await run(makePreflightCtx({ splitterOnChain: () => getAddress(OTHER) }), { feeRoute: { kind: 'split', slots: [{ address: 'HOLDERS', share: 5000 }, { address: OTHER, share: 5000 }] } });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /splitter.*differ/i), plan.errors.join(' | '));
  assert.equal(plan.predicted, null);
});

test('no enabled row for (quote, tier, window) is an error naming all three', async () => {
  const plan = await run(makePreflightCtx(), { tierPct: 3, windowSec: 30 });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /no enabled launch row for HYPE, 3% and a 30 s anti-snipe window/), plan.errors.join(' | '));
});

test('several rows for one (quote, tier, window) put findRow\'s refusal in errors; no row is picked', async () => {
  const menu = [...ROWS, normalizeRow(9, cfg({ quote: HYPE }))];
  const plan = await run(makePreflightCtx({ menu }));
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /several rows.*refusing to guess/), plan.errors.join(' | '));
  assert.equal(plan.row, null);
});

test('launchEnabled false is an error', async () => {
  const plan = await run(makePreflightCtx({ launchEnabled: false }));
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /launches switched off/), plan.errors.join(' | '));
});

test('RPC health with sends.enabled false, or a sends.reason, is an error', async () => {
  const off = await run(makePreflightCtx({ health: { ok: true, sends: { enabled: false, reason: 'off' }, reason: 'off' } }));
  assert.ok(has(off, /not accepting sends.*off/), off.errors.join(' | '));
  const paused = await run(makePreflightCtx({ health: { ok: true, sends: { enabled: true, reason: 'inbox-stalled' }, reason: 'inbox-stalled' } }));
  assert.ok(has(paused, /inbox-stalled/), paused.errors.join(' | '));
});

test('an unknown quote asset is an error', async () => {
  const plan = await run(makePreflightCtx(), { quote: '0x00000000000000000000000000000000000000aa' });
  assert.ok(has(plan, /not an enabled quote/), plan.errors.join(' | '));
  const bad = await run(makePreflightCtx(), { quote: 'nope' });
  assert.ok(has(bad, /quote asset is not a valid address/), bad.errors.join(' | '));
});

test('no dev wallet is an error, not a throw', async () => {
  const plan = await run(makePreflightCtx(), {}, keystore({ noDev: true }));
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /no dev wallet/), plan.errors.join(' | '));
});

test('a dev wallet with code (an EIP-7702 delegation) is refused', async () => {
  const ctx = makePreflightCtx({ code: { [DEV.address]: '0xef0100' + '11'.repeat(20) } });
  const plan = await run(ctx);
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /dev wallet.*delegated/), plan.errors.join(' | '));
  assert.deepEqual(ctx.uploads, []);
});

test('a dev balance below value + gas limit x maxFeePerGas is an error', async () => {
  const need = ONE + GAS_LIMIT * MAX_FEE;
  const short = await run(makePreflightCtx({ balance: { [DEV.address]: need - 1n } }), { buys: [] });
  assert.equal(short.ok, false);
  assert.ok(has(short, /dev wallet holds .* HYPE; the launch needs up to/), short.errors.join(' | '));
  assert.ok(short.predicted.token); // the predictions and the simulation still ran
  const exact = await run(makePreflightCtx({ balance: { [DEV.address]: need } }), { buys: [] });
  assert.equal(exact.ok, true, exact.errors.join(' | '));
});

test('a dev balance below the fee plus the first buy skips the quote and the simulation', async () => {
  const ctx = makePreflightCtx({ balance: { [DEV.address]: ONE / 2n } });
  const plan = await run(ctx);
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /dev wallet holds 0\.5 HYPE; the launch fee and the first buy need 1 HYPE/), plan.errors.join(' | '));
  assert.equal(launchCalls(ctx).length, 0);
  assert.equal(plan.firstBuy.expectedOut, null);
  assert.equal(plan.gasLimit, null);
  assert.equal(plan.errors.filter((e) => /dev wallet holds/.test(e)).length, 1);
});

test('a first buy above FIRST_BUY_MAX_SUPPLY_PCT of supply is an error naming the cap', async () => {
  // LINEAR: 1000 tokens per HYPE; 10% of 1e9 tokens = 1e8 tokens = 100,000 HYPE.
  const ctx = makePreflightCtx({ balance: { [DEV.address]: 1_000_000n * ONE } });
  const plan = await run(ctx, { firstBuy: '100001', buys: [] });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /above the 10% cap \(FIRST_BUY_MAX_SUPPLY_PCT\)/), plan.errors.join(' | '));
  const atCap = await run(makePreflightCtx({ balance: { [DEV.address]: 1_000_000n * ONE } }), { firstBuy: '100000', buys: [] });
  assert.equal(atCap.ok, true, atCap.errors.join(' | '));
});

test('a predicted token that already has code is an error', async () => {
  const ctx = makePreflightCtx();
  // Asked after predictTokenAddress, so the salt preflight drew is on record.
  ctx.state.codeFn = (a) => (a === L.predictTokenLocal({ factory: ADDR.factory, sender: DEV.address, salt: lastSalt(ctx), tokenMaster: MODS.tokenMaster }) ? '0x6080' : null);
  const plan = await run(ctx);
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /predicted token .* already has code/), plan.errors.join(' | '));
  assert.equal(launchCalls(ctx).length, 0);
});

test('local and on-chain token predictions that differ are an error: never launch on a disagreement', async () => {
  const ctx = makePreflightCtx({ tokenOnChain: () => getAddress(OTHER) });
  const plan = await run(ctx);
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /predicted .* differ/), plan.errors.join(' | '));
  assert.equal(plan.predicted, null);
  assert.equal(launchCalls(ctx).length, 0);
});

test('a simulation that returns a different token is an error', async () => {
  const plan = await run(makePreflightCtx({ simToken: getAddress(OTHER) }));
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /simulation returned token .*not the predicted/), plan.errors.join(' | '));
  assert.equal(plan.gasLimit, null);
});

test('a simulation revert is one plain sentence', async () => {
  const plan = await run(makePreflightCtx({ simError: revert('InvalidFeeRecipient') }), { firstBuy: '0', buys: [] });
  assert.equal(plan.ok, false);
  assert.ok(plan.errors.includes("Montra's simulation of this launch reverted with InvalidFeeRecipient: A fee recipient is not allowed (zero address or a system contract)."), plan.errors.join(' | '));
});

test('a simulation transport error says Montra could not be reached, and guesses nothing', async () => {
  const plan = await run(makePreflightCtx({ simError: new RpcError({ code: 502, message: 'HTTP 502 from RPC' }) }), { firstBuy: '0', buys: [] });
  assert.ok(plan.errors.includes('Could not reach Montra to simulate the launch: HTTP 502 from RPC'), plan.errors.join(' | '));
  assert.equal(plan.gasLimit, null);
});

test('ERC-20 row, factory allowance short: needsFactoryApproval, simulation skipped with a warning, value === fee only', async () => {
  const ctx = makePreflightCtx({ launchFee: 7n, erc20: { [DEV.address]: 5n * ONE, [`${DEV.address}>${ADDR.factory}`]: ONE - 1n } });
  const plan = await run(ctx, { quote: MONTRA, buys: [] });
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(plan.needsFactoryApproval, true);
  assert.equal(plan.value, '7');
  assert.ok(plan.warnings.some((w) => /approve\(factory/.test(w) && /after that approval lands/.test(w)), plan.warnings.join(' | '));
  assert.equal(launchCalls(ctx).length, 0); // neither the quote probe nor the simulation can pass without the allowance
  assert.equal(plan.gasLimit, null);
  assert.equal(plan.firstBuy.expectedOut, null);
  assert.equal(plan.params.firstBuyMinOut, null); // never a silent 0 minimum
  assert.equal(plan.params.firstBuyAmount, ONE.toString());
  assert.equal(plan.cost.hype, null);
  assert.equal(plan.cost.quote, ONE.toString());
});

test('ERC-20 row with the allowance in place: quoted and simulated, value === fee only', async () => {
  const ctx = makePreflightCtx({ launchFee: 7n, erc20: { [DEV.address]: 5n * ONE, [`${DEV.address}>${ADDR.factory}`]: 5n * ONE } });
  const plan = await run(ctx, { quote: MONTRA, buys: [] });
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(plan.needsFactoryApproval, false);
  assert.equal(plan.value, '7');
  assert.equal(plan.firstBuy.expectedOut, (1000n * ONE).toString());
  assert.equal(plan.gasLimit, GAS_LIMIT.toString());
  const [c0, c1] = BigInt(MONTRA) < BigInt(plan.predicted.token) ? [MONTRA, plan.predicted.token] : [plan.predicted.token, MONTRA];
  assert.deepEqual([plan.predicted.key.currency0, plan.predicted.key.currency1], [c0, c1]);
});

test('ERC-20 row: a dev quote balance below the first buy is an error', async () => {
  const plan = await run(makePreflightCtx({ erc20: { [DEV.address]: ONE - 1n, [`${DEV.address}>${ADDR.factory}`]: 5n * ONE } }), { quote: MONTRA, buys: [] });
  assert.ok(has(plan, /dev wallet holds .* MONTRA; the first buy needs 1 MONTRA/), plan.errors.join(' | '));
});

test('window row: plan.window.seconds is set, every buy is an estimate, and a warning says buys wait', async () => {
  const plan = await run(makePreflightCtx(), { windowSec: 5 });
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(plan.row.id, 5);
  assert.deepEqual(plan.window, { seconds: 5 });
  assert.ok(plan.buys.length === 2 && plan.buys.every((b) => b.estimate === true));
  assert.ok(plan.warnings.some((w) => /5 s anti-snipe window/.test(w) && /wait until it ends/.test(w)), plan.warnings.join(' | '));
  assert.equal(plan.etaSeconds, Math.ceil(10 + 5 + 2 * 3.4 * 2));
});

test('a buy wallet that is not a bundle wallet is an error', async () => {
  const plan = await run(makePreflightCtx(), { buys: [{ walletId: 'dev1', amount: '0.1' }] });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /dev1 is not one of your bundle wallets/), plan.errors.join(' | '));
});

test('a buy wallet listed twice, or with no amount, is an error', async () => {
  const plan = await run(makePreflightCtx(), { buys: [{ walletId: 'w1', amount: '0.1' }, { walletId: 'w1', amount: '0.2' }, { walletId: 'w2', amount: '0' }] });
  assert.ok(has(plan, /listed twice/), plan.errors.join(' | '));
  assert.ok(has(plan, /"two".*no buy amount/), plan.errors.join(' | '));
});

test('HYPE row: a wallet short of amount + (swap + approve gas) x maxFee is an error naming it', async () => {
  const need = ONE / 10n + (GAS.swapCap + GAS.approve) * MAX_FEE;
  const plan = await run(makePreflightCtx({ balance: { [W1.address]: need - 1n, [W2.address]: (2n * ONE) / 10n + GAS.swapCap * MAX_FEE } }), { approveAfterBuy: true });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, new RegExp(`Wallet "one" \\(${W1.address}\\) holds .* HYPE; its buy needs up to`)), plan.errors.join(' | '));
  assert.ok(has(plan, /Wallet "two"/), plan.errors.join(' | ')); // two lacks the approve gas
  assert.ok(plan.predicted.token); // the rest of the plan is still there to show
  const noApprove = await run(makePreflightCtx({ balance: { [W1.address]: need, [W2.address]: (2n * ONE) / 10n + GAS.swapCap * MAX_FEE } }), { approveAfterBuy: false });
  assert.equal(noApprove.ok, true, noApprove.errors.join(' | '));
});

test('a buy wallet with code is refused', async () => {
  const plan = await run(makePreflightCtx({ code: { [W2.address]: '0xef0100' + '22'.repeat(20) } }));
  assert.ok(has(plan, /Wallet "two" .* has code/), plan.errors.join(' | '));
});

test('ERC-20 row: a wallet without a router allowance gets an error pointing to the Transfer page; one short of quote too', async () => {
  const dev = { [DEV.address]: 5n * ONE, [`${DEV.address}>${ADDR.factory}`]: 5n * ONE };
  const erc20 = { ...dev, [W1.address]: ONE, [`${W1.address}>${ADDR.router}`]: 0n, [W2.address]: ONE / 10n, [`${W2.address}>${ADDR.router}`]: MaxUint256 };
  const plan = await run(makePreflightCtx({ erc20 }), { quote: MONTRA });
  assert.equal(plan.ok, false);
  assert.ok(has(plan, /Wallet "one" .* has not approved the router for MONTRA.*Transfer page/), plan.errors.join(' | '));
  assert.ok(has(plan, /Wallet "two" .* holds 0\.1 MONTRA; its buy needs 0\.2 MONTRA/), plan.errors.join(' | '));
});

test('when the dev wallet cannot fund the cumulative quote, the buys are left unpriced with a warning (no guessing)', async () => {
  // Enough for the launch and the first buy, not for pricing the wallet buys on top.
  const ctx = makePreflightCtx({ balance: { [DEV.address]: ONE + ONE / 20n } });
  const plan = await run(ctx);
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(plan.firstBuy.expectedOut, (1000n * ONE).toString());
  assert.deepEqual(plan.buys.map((b) => [b.expectedOut, b.pctOfSupply]), [[null, null], [null, null]]);
  assert.equal(plan.teamPct, null);
  assert.ok(plan.warnings.some((w) => /wallet buys are not priced/.test(w)), plan.warnings.join(' | '));
});

test('no first buy: the plan has a zero first buy and value === fee', async () => {
  const plan = await run(makePreflightCtx({ launchFee: 3n }), { firstBuy: '', buys: [{ walletId: 'w1', amount: '0.1' }] });
  assert.equal(plan.ok, true, plan.errors.join(' | '));
  assert.equal(plan.value, '3');
  assert.deepEqual(plan.firstBuy, { amountIn: '0', expectedOut: '0', minOut: '0', pctOfSupply: 0 });
  assert.equal(plan.buys[0].expectedOut, (100n * ONE).toString()); // out(0 + 0.1) - out(0)
});

function lastSalt(ctx) {
  const c = [...ctx.read.calls].reverse().find((x) => x.method === 'eth_call' && x.params[0].data.startsWith(FACTORY.getFunction('predictTokenAddress').selector));
  return c ? FACTORY.decodeFunctionData('predictTokenAddress', c.params[0].data)[1] : '0x' + '00'.repeat(32);
}
