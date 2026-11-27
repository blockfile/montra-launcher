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

// Block time follows `clock.t` (sleep advances it 1 s); the schedule answers zeros for the
// first `lag` reads, as a read node that has not applied the launch block yet would.
function clockedRpc(endsAt, lag, clock) {
  let reads = 0;
  return fakeRpc({
    eth_call: ethCallHandler({ [LENS_ADDR]: { iface: LENS, fns: { buyFeeSchedule: () => ((reads += 1) <= lag ? [0n, 0n, 0n, 0n, 0n] : [990000n, 10000n, 0n, BigInt(endsAt), 10000n]) } } }),
    eth_getBlockByNumber: () => ({ number: '0x1', timestamp: '0x' + clock.t.toString(16), baseFeePerGas: '0x1' }),
  });
}
const tick = (clock) => async () => { clock.t += 1; };
const scheduleReads = (rpc) => rpc.calls.filter((c) => c.method === 'eth_call').length;

test('expectWindow: a zero schedule means not visible yet; it is read again, then waited out', async () => {
  const clock = { t: 990 };
  const rpc = clockedRpc(1000, 2, clock);
  assert.equal(await waitForWindowEnd({ rpc, ...base, expectWindow: true, sleep: tick(clock) }), 1000);
  assert.equal(clock.t, 1000);
  assert.equal(scheduleReads(rpc), 3);
});

test('expectWindow: a schedule never visible fails closed after maxUnseen reads', async () => {
  const clock = { t: 990 };
  const rpc = clockedRpc(1000, Infinity, clock);
  await assert.rejects(waitForWindowEnd({ rpc, ...base, expectWindow: true, maxUnseen: 4, sleep: tick(clock) }), /has not shown this pool's anti-snipe window after 4 reads/);
  assert.equal(scheduleReads(rpc), 4);
});

test('notBefore floors the end: the later of it and the lens endsAt is waited for', async () => {
  const clock = { t: 990 };
  assert.equal(await waitForWindowEnd({ rpc: clockedRpc(1000, 0, clock), ...base, notBefore: 1004, sleep: tick(clock) }), 1004);
  assert.equal(clock.t, 1004);
  clock.t = 990;
  assert.equal(await waitForWindowEnd({ rpc: clockedRpc(1007, 0, clock), ...base, notBefore: 995, sleep: tick(clock) }), 1007);
  assert.equal(clock.t, 1007);
  clock.t = 990;
  // Without expectWindow a zero schedule still means no window, but notBefore holds.
  assert.equal(await waitForWindowEnd({ rpc: clockedRpc(0, Infinity, clock), ...base, notBefore: 993, sleep: tick(clock) }), 993);
  assert.equal(clock.t, 993);
});

test('waitForWindowEnd resolves at once when no window is active', async () => {
  const rpc = rpcWith(0, [990]);
  const ticks = [];
  await waitForWindowEnd({ rpc, ...base, sleep: async () => assert.fail('no sleep'), onTick: (s) => ticks.push(s) });
  assert.deepEqual(ticks, []);
  const past = rpcWith(1000, [1005]);
  assert.equal((await buyWindow(past, LENS_ADDR, HOOK, POOL_ID)).active, false);
});
