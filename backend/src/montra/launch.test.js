'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MaxUint256, id, getAddress, ZeroAddress } = require('ethers');
const L = require('./launch');
const { FACTORY, POOL_MANAGER, HYPE, ALL_ERRORS } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');
const { RpcError } = require('../rpc/client');
const V = require('../../test/fixtures/launchVectors.json');

const FAC = '0x0000000000000000000000000000000000000f01';
const LIQUIDV = {
  token: '0xd12609ddb1cd18280c7c14fb2cb5091cfea37f2d',
  hook: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC',
  poolId: '0xf8fd4b7062bba1c01d8d981e982cc80a8598a787280ce0c4ef08fee659a5217a',
};
const VECTORS = Object.entries(V).filter(([k]) => /^vector\d+$/.test(k));
const minimal = (over = {}) => L.buildLaunchParams({ name: 'a', symbol: 'a', metadataURI: '', logoURI: '', description: '', socials: {}, configId: 0, supply: 0n, salt: L.newSalt(), feeRecipients: [], feeShares: [], firstBuyAmount: 0n, firstBuyMinOut: 0n, ...over });

test('poolId of LiquidV matches its live pool', () => {
  const key = L.poolKeyFor({ quote: HYPE, token: LIQUIDV.token, hook: LIQUIDV.hook });
  assert.equal(key.currency0, HYPE);
  assert.equal(key.fee, 0x800000);
  assert.equal(key.tickSpacing, 200);
  assert.equal(L.poolIdOf(key), LIQUIDV.poolId);
});

test('currencies are sorted numerically', () => {
  const a = '0x00000000000000000000000000000000000000ff';
  const b = '0x0000000000000000000000000000000000000100';
  assert.equal(L.poolKeyFor({ quote: b, token: a, hook: LIQUIDV.hook }).currency0.toLowerCase(), a);
});

test('the vector file has LiquidV, a direct site launch and splitter vectors', () => {
  assert.equal(V.vector1.sender, '0xdDe7f58e17e0B3B55a7493d9EB89d608Fcef134D');
  assert.equal(V.vector1.token, '0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D');
  assert.ok(V.vector2.firstBuyMinOut);
  assert.ok(VECTORS.filter(([, v]) => v.splitter).length >= 2);
});

for (const [name, v] of VECTORS) {
  test(`facts 2.5 ${name}: local CREATE2 token, poolId and key reproduce (${v.name})`, () => {
    const token = L.predictTokenLocal({ factory: v.factory, sender: v.sender, salt: v.salt, tokenMaster: v.tokenMaster });
    assert.equal(token, getAddress(v.token));
    const key = L.poolKeyFor({ quote: v.quote, token: v.token, hook: v.hook });
    assert.equal(L.poolIdOf(key), v.poolId);
    if (v.currency0) {
      assert.equal(key.currency0, getAddress(v.currency0));
      assert.equal(key.currency1, getAddress(v.currency1));
      assert.equal(getAddress(v.quote) === key.currency0, v.quoteIsCurrency0);
    }
    if (v.saltLabel) assert.equal(id(v.saltLabel), v.salt);
  });
}

for (const [name, v] of VECTORS.filter(([, x]) => x.splitter)) {
  test(`facts 2.3 ${name}: local splitter prediction reproduces`, () => {
    assert.equal(L.predictSplitterLocal({ factory: v.factory, splitterMaster: v.splitterMaster, poolId: v.poolId }), getAddress(v.splitter));
  });
}

test('on-chain predictions call predictTokenAddress / predictSplitterAddress and checksum the answer', async () => {
  const v = V.vector3;
  const seen = [];
  const rpc = fakeRpc({ eth_call: ethCallHandler({ [FAC]: { iface: FACTORY, fns: {
    predictTokenAddress: (args) => { seen.push(['t', args[0], args[1], Number(args[2])]); return [v.token.toLowerCase()]; },
    predictSplitterAddress: (args) => { seen.push(['s', Number(args[0]), args[1]]); return [v.splitter.toLowerCase()]; },
  } } }) });
  assert.equal(await L.predictTokenOnChain(rpc, FAC, { sender: v.sender, salt: v.salt, configId: v.configId }), v.token);
  assert.equal(await L.predictSplitterOnChain(rpc, FAC, { configId: v.configId, poolId: v.poolId }), v.splitter);
  assert.deepEqual(seen, [['t', v.sender, v.salt, 2], ['s', 2, v.poolId]]);
});

test('buildLaunchParams fills profile, permit and fee route', () => {
  const p = L.buildLaunchParams({
    name: 'Test', symbol: 'TST', metadataURI: 'ipfs://doc', logoURI: 'ipfs://img', description: 'd',
    socials: { twitter: 'https://x.com/t' }, configId: 0, supply: 0n, salt: '0x' + '01'.repeat(32),
    feeRecipients: [], feeShares: [], firstBuyAmount: 10n ** 18n, firstBuyMinOut: 5n,
  });
  assert.equal(p.profile.socials.extra, '');
  assert.equal(p.profile.socials.telegram, '');
  assert.equal(p.profile.logo, 'ipfs://img');
  assert.equal(p.permit.deadline, 0n);
  const data = L.encodeLaunch(p);
  assert.equal(data.slice(0, 10), '0x579ba2d5');
  const back = FACTORY.decodeFunctionData('launch', data)[0];
  assert.equal(back.symbol, 'TST');
  assert.equal(back.firstBuyAmount, 10n ** 18n);
});

test('buildLaunchParams reproduces the V2 site launch inputs and a split route', () => {
  const v = V.vector2;
  const p = L.buildLaunchParams({ name: 'n', symbol: 's', metadataURI: 'm', logoURI: 'l', description: '', socials: {}, configId: v.configId, supply: BigInt(v.supply), salt: v.salt, feeRecipients: V.vector3.feeRecipients, feeShares: V.vector3.feeShares, firstBuyAmount: BigInt(v.firstBuyAmount), firstBuyMinOut: BigInt(v.firstBuyMinOut) });
  const back = FACTORY.decodeFunctionData('launch', L.encodeLaunch(p))[0];
  assert.equal(back.salt, v.salt);
  assert.equal(back.supply, 10n ** 27n);
  assert.deepEqual([...back.feeShares].map(Number), [5000, 5000]);
  assert.deepEqual([...back.feeRecipients].map((a) => a.toLowerCase()), V.vector3.feeRecipients.map((a) => a.toLowerCase()));
  assert.equal(L.launchValue({ quote: v.quote, launchFee: 0n, firstBuyAmount: BigInt(v.firstBuyAmount) }), BigInt(v.value));
});

test('launch value: fee + first buy on HYPE rows, fee only on ERC-20 rows', () => {
  assert.equal(L.launchValue({ quote: HYPE, launchFee: 3n, firstBuyAmount: 10n }), 13n);
  assert.equal(L.launchValue({ quote: '0x00000000000000000000000000000000000000aa', launchFee: 3n, firstBuyAmount: 10n }), 3n);
});

test('quoteFirstBuy reads the received amount out of FirstBuySlippage', async () => {
  const err = ALL_ERRORS.getError('FirstBuySlippage');
  const args = err.inputs.map((i, k) => (k === 0 ? 12345n : i.baseType === 'address' ? HYPE : 0n));
  const rpc = fakeRpc({ eth_call: ([tx]) => {
    const p = FACTORY.decodeFunctionData('launch', tx.data)[0];
    assert.equal(p.firstBuyMinOut, MaxUint256);
    throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('FirstBuySlippage', args) });
  } });
  assert.equal(await L.quoteFirstBuy(rpc, { factory: FAC, from: HYPE, params: minimal({ firstBuyAmount: 1n }), value: 1n }), 12345n);
});

test('quoteFirstBuy throws when the probe succeeds, never guessing', async () => {
  const rpc = fakeRpc({ eth_call: () => FACTORY.encodeFunctionResult('launch', [LIQUIDV.token, LIQUIDV.poolId]) });
  await assert.rejects(L.quoteFirstBuy(rpc, { factory: FAC, from: HYPE, params: minimal(), value: 0n }), /did not revert/);
});

test('quoteFirstBuy throws LaunchSimulationError on a different revert', async () => {
  const rpc = fakeRpc({ eth_call: () => { throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('IncorrectValue', []) }); } });
  await assert.rejects(L.quoteFirstBuy(rpc, { factory: FAC, from: HYPE, params: minimal(), value: 0n }), (e) => e instanceof L.LaunchSimulationError && e.revert.name === 'IncorrectValue');
});

test('quoteFirstBuy rethrows a transport error that is not a revert', async () => {
  const rpc = fakeRpc({ eth_call: () => { throw new RpcError({ code: -32000, message: 'insufficient funds for gas * price + value' }); } });
  await assert.rejects(L.quoteFirstBuy(rpc, { factory: FAC, from: HYPE, params: minimal(), value: 0n }), (e) => !(e instanceof L.LaunchSimulationError) && /insufficient funds/.test(e.message));
});

test('simulateLaunch decodes (token, poolId) and turns reverts into LaunchSimulationError', async () => {
  const ok = fakeRpc({ eth_call: () => FACTORY.encodeFunctionResult('launch', [LIQUIDV.token, LIQUIDV.poolId]) });
  const params = minimal();
  const r = await L.simulateLaunch(ok, { factory: FAC, from: HYPE, params, value: 0n });
  assert.equal(r.token.toLowerCase(), LIQUIDV.token);
  assert.equal(r.poolId, LIQUIDV.poolId);
  const bad = fakeRpc({ eth_call: () => { throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('IncorrectValue', ALL_ERRORS.getError('IncorrectValue').inputs.map(() => 0n)) }); } });
  await assert.rejects(L.simulateLaunch(bad, { factory: FAC, from: HYPE, params, value: 0n }), (e) => e instanceof L.LaunchSimulationError && e.revert.name === 'IncorrectValue');
});

test('estimateLaunchGas pads by 1.3x', async () => {
  const rpc = fakeRpc({ eth_estimateGas: () => '0x100000' });
  assert.equal(await L.estimateLaunchGas(rpc, { factory: FAC, from: HYPE, params: minimal(), value: 0n }), (0x100000n * 13n + 9n) / 10n);
});

function receiptFor(v, { withLaunched = true, withInit = true, extra = [] } = {}) {
  const PM = '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1';
  const logs = [...extra];
  if (withLaunched) {
    const e = FACTORY.encodeEventLog('TokenLaunched', [v.token, v.sender, v.poolId, v.configId, v.quote, true, 10n ** 27n, 169800, v.token, false, 111n, 222n]);
    logs.push({ address: v.factory.toLowerCase(), topics: e.topics, data: e.data });
  }
  if (withInit) {
    const e = POOL_MANAGER.encodeEventLog('Initialize', [v.poolId, ZeroAddress, v.token, 0x800000, 200, v.hook, 385350023123796245667272766987274n, 169800]);
    logs.push({ address: PM.toLowerCase(), topics: e.topics, data: e.data });
  }
  return { logs, PM };
}

test('decodeLaunchReceipt decodes TokenLaunched and Initialize with the facts field names', () => {
  const v = V.vector1;
  const { logs, PM } = receiptFor(v);
  const r = L.decodeLaunchReceipt({ logs }, { factory: v.factory, poolManager: PM });
  assert.equal(r.token, getAddress(v.token));
  assert.equal(r.poolId, v.poolId);
  assert.equal(r.creator, getAddress(v.sender));
  assert.equal(r.configId, 1);
  assert.equal(r.quote, ZeroAddress);
  assert.equal(r.quoteIsCurrency0, true);
  assert.equal(r.supply, 10n ** 27n);
  assert.equal(r.startTick, 169800);
  assert.equal(r.feeRecipient, getAddress(v.token));
  assert.equal(r.feeLocked, false);
  assert.equal(r.firstBuyIn, 111n);
  assert.equal(r.firstBuyOut, 222n);
  assert.deepEqual(r.key, { currency0: ZeroAddress, currency1: getAddress(v.token), fee: 0x800000, tickSpacing: 200, hooks: getAddress(v.hook) });
  assert.equal(L.poolIdOf(r.key), v.poolId);
});

test('decodeLaunchReceipt ignores look-alike logs from other emitters and tolerates a missing Initialize', () => {
  const v = V.vector1;
  const decoy = receiptFor({ ...v, token: v.token, sender: v.sender }, { withInit: false });
  const other = { ...decoy.logs[0], address: '0x00000000000000000000000000000000000000aa' };
  const { logs, PM } = receiptFor(v, { withInit: false, extra: [other] });
  const r = L.decodeLaunchReceipt({ logs }, { factory: v.factory, poolManager: PM });
  assert.equal(r.token, getAddress(v.token));
  assert.equal(r.key, null);
});

test('decodeLaunchReceipt throws when there is no TokenLaunched log', () => {
  const v = V.vector1;
  const { logs, PM } = receiptFor(v, { withLaunched: false });
  assert.throws(() => L.decodeLaunchReceipt({ logs }, { factory: v.factory, poolManager: PM }), /no TokenLaunched/);
});
