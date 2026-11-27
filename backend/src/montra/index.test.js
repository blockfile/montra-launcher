'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMontra } = require('./index');
const { fakeClock } = require('../../test/helpers/clock');

test('caches each read for ttlMs, and fresh forces a reload', async () => {
  const c = fakeClock(0);
  let loads = 0;
  const m = createMontra({ rpc: {}, registry: '0x1', ttlMs: 1000, now: c.now, loaders: { addresses: async () => { loads += 1; return { factory: '0xf' }; } } });
  await m.addresses();
  await m.addresses();
  assert.equal(loads, 1);
  c.advance(1001);
  await m.addresses();
  assert.equal(loads, 2);
  await m.addresses({ fresh: true });
  assert.equal(loads, 3);
});
