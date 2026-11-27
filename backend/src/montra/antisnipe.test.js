'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buyWindow, waitForWindowEnd } = require('./antisnipe');
const { LENS } = require('./abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const LENS_ADDR = '0x0000000000000000000000000000000000000f02';
const HOOK = '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC';
const POOL_ID = '0x' + '11'.repeat(32);

function rpcWith(endsAt, stamps) {
  let i = 0;
  return fakeRpc({
    eth_call: ethCallHandler({ [LENS_ADDR]: { iface: LENS, fns: { buyFeeSchedule: () => [990000n, 10000n, 0n, BigInt(endsAt), 10000n] } } }),
    eth_getBlockByNumber: () => {
      const t = stamps[Math.min(i++, stamps.length - 1)];
      return { number: '0x1', timestamp: '0x' + t.toString(16), baseFeePerGas: '0x1' };
    },
  });
}
const base = { lens: LENS_ADDR, hook: HOOK, poolId: POOL_ID };

test('buyWindow reports an active window', async () => {
  const w = await buyWindow(rpcWith(1000, [990]), LENS_ADDR, HOOK, POOL_ID);
  assert.deepEqual(w, { active: true, endsAt: 1000, nowPips: 10000 });
});

test('waitForWindowEnd polls until the block time reaches endsAt', async () => {
  const rpc = rpcWith(1000, [990, 990, 995, 1001]); // buyWindow, then the loop: 990, 995, 1001
  const ticks = []; const sleeps = [];
  await waitForWindowEnd({ rpc, ...base, sleep: async (ms) => { sleeps.push(ms); }, onTick: (s) => ticks.push(s) });
  assert.deepEqual(ticks, [10, 5]);
  assert.equal(sleeps.length, 2);
  assert.equal(rpc.calls.filter((c) => c.method === 'eth_getBlockByNumber').length, 4);
});

test('waitForWindowEnd resolves at once when no window is active', async () => {
  const rpc = rpcWith(0, [990]);
  const ticks = [];
  await waitForWindowEnd({ rpc, ...base, sleep: async () => assert.fail('no sleep'), onTick: (s) => ticks.push(s) });
  assert.deepEqual(ticks, []);
  const past = rpcWith(1000, [1005]);
  assert.equal((await buyWindow(past, LENS_ADDR, HOOK, POOL_ID)).active, false);
});
