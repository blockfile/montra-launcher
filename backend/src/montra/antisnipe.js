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

async function waitForWindowEnd({ rpc, lens, hook, poolId, sleep = defaultSleep, onTick = () => {}, pollMs = 1000 }) {
  const { endsAt } = await buyWindow(rpc, lens, hook, poolId);
  if (!endsAt) return;
  for (;;) {
    const t = (await latestBlock(rpc)).timestamp;
    if (t >= endsAt) return;
    onTick(endsAt - t);
    await sleep(pollMs);
  }
}

module.exports = { buyWindow, waitForWindowEnd };
