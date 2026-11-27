'use strict';
const { LENS } = require('./abi');
const { callView, latestBlock } = require('./call');

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// LaunchLens.buyFeeSchedule(hook, poolId) returns
// (uint24 startPips, uint24 endPips, uint40 startsAt, uint40 endsAt, uint24 nowPips)
// (implementation-facts.md §1). A pool with no window answers all zeros.
async function buyWindow(rpc, lens, hook, poolId) {
  const r = await callView(rpc, { to: lens, iface: LENS, fn: 'buyFeeSchedule', args: [hook, poolId] });
  const endsAt = Number(r.endsAt);
  const t = (await latestBlock(rpc)).timestamp;
  return { active: endsAt > t, endsAt: endsAt > 0 ? endsAt : null, nowPips: Number(r.nowPips) };
}

// Waits until the latest block time reaches the window's end: a buy pays the plain pool fee
// from block.timestamp >= earlyBuyFeeUntil (docs 1008, 1014, 1022, 1434). Returns that end
// (0 when there is no window).
//   notBefore     a floor on the end (the caller's own t0 + window), whatever the lens says.
//   expectWindow  the caller knows the pool has a window, so a zero schedule means "not visible
//                 on this read node yet": it is read again, never taken for "no window", and
//                 after maxUnseen reads the wait fails closed.
async function waitForWindowEnd({ rpc, lens, hook, poolId, sleep = defaultSleep, onTick = () => {}, pollMs = 1000, notBefore = 0, expectWindow = false, maxUnseen = 120 }) {
  let endsAt = null;
  for (let reads = 1; ; reads += 1) {
    ({ endsAt } = await buyWindow(rpc, lens, hook, poolId));
    if (endsAt || !expectWindow) break;
    if (reads >= maxUnseen) throw new Error(`Montra's lens has not shown this pool's anti-snipe window after ${reads} reads.`);
    await sleep(pollMs);
  }
  const end = Math.max(endsAt || 0, notBefore || 0);
  if (!end) return 0;
  for (;;) {
    const t = (await latestBlock(rpc)).timestamp;
    if (t >= end) return end;
    onTick(end - t);
    await sleep(pollMs);
  }
}

module.exports = { buyWindow, waitForWindowEnd };
