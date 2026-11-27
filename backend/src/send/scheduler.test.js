'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('./scheduler');
const { fakeClock } = require('../../test/helpers/clock');

async function drain(s, kinds) {
  await Promise.all(kinds.map(([kind, prio]) => s.acquire(kind, prio)));
  return s.sentLog();
}

test('sends are at least gapMs apart', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ now: c.now, sleep: c.sleep });
  const log = await drain(s, [['trade'], ['trade'], ['trade']]);
  assert.deepEqual(log.map((e) => e.at), [0, 3100, 6200]);
});

test('no more than perMin sends in any rolling minute', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ perMin: 18, gapMs: 1, now: c.now, sleep: c.sleep });
  const log = await drain(s, Array.from({ length: 19 }, () => ['trade']));
  assert.equal(log.length, 19);
  assert.ok(log[18].at - log[0].at >= 60_000, `19th at ${log[18].at}`);
  for (let i = 18; i < log.length; i++) assert.ok(log[i].at - log[i - 18].at >= 60_000);
});

test('approvals are capped at approvalsPerMin, trades are not held back by them', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ perMin: 18, gapMs: 1, approvalsPerMin: 9, now: c.now, sleep: c.sleep });
  const log = await drain(s, [...Array.from({ length: 10 }, () => ['approval']), ['trade']]);
  const approvals = log.filter((e) => e.kind === 'approval');
  assert.ok(approvals[9].at - approvals[0].at >= 60_000);
  const trade = log.find((e) => e.kind === 'trade');
  assert.ok(trade.at < 60_000, 'the trade went out before the 10th approval');
});

test('plain transfers are capped at transfersPerMin', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ perMin: 18, gapMs: 1, transfersPerMin: 10, now: c.now, sleep: c.sleep });
  const log = await drain(s, Array.from({ length: 11 }, () => ['transfer']));
  assert.ok(log[10].at - log[0].at >= 60_000);
});

test('priority 0 is served before queued priority 1', async () => {
  const c = fakeClock(0);
  const s = createScheduler({ gapMs: 1000, now: c.now, sleep: c.sleep });
  const order = [];
  const p = [
    s.acquire('transfer', 1).then(() => order.push('t1')),
    s.acquire('transfer', 1).then(() => order.push('t2')),
    s.acquire('trade', 0).then(() => order.push('buy')),
  ];
  await Promise.all(p);
  assert.deepEqual(order, ['t1', 'buy', 't2']);
});
