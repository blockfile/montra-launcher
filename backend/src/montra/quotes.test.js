'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { listQuotes } = require('./quotes');
const { QUOTE_REGISTRY, ERC20, HYPE } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const QR = '0x0000000000000000000000000000000000000f05';
const KNTQ = '0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0';
const EQSPCX = '0x8264c91CedFE6CC078116083d5a3e198c16B1898';
const OFF = '0x00000000000000000000000000000000000000dd';
const ASSETS = [HYPE, KNTQ, OFF, EQSPCX];
const ENABLED = new Map([[HYPE, true], [KNTQ, true], [OFF, false], [EQSPCX, true]]);

function rpc() {
  return fakeRpc({ eth_call: ethCallHandler({
    [QR]: { iface: QUOTE_REGISTRY, fns: {
      count: () => [BigInt(ASSETS.length)],
      at: ([i]) => [ASSETS[Number(i)]],
      get: ([a]) => [[ENABLED.get(a), true, 18, 200, 'X']],
    } },
    [KNTQ]: { iface: ERC20, fns: { symbol: () => ['KNTQ'], decimals: () => [18n] } },
    [EQSPCX]: { iface: ERC20, fns: { symbol: () => ['EQSPCX'], decimals: () => [8n] } },
  }) });
}

test('lists enabled quotes only, HYPE first, ERC-20 metadata from the token', async () => {
  const q = await listQuotes(rpc(), { quoteRegistry: QR });
  assert.deepEqual(q, [
    { address: HYPE, symbol: 'HYPE', decimals: 18, native: true },
    { address: KNTQ, symbol: 'KNTQ', decimals: 18, native: false },
    { address: EQSPCX, symbol: 'EQSPCX', decimals: 8, native: false },
  ]);
});
