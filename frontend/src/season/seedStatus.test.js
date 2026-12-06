import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_WORDS, orderByStatus, seedStatus, statusCounts } from './seedStatus.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();
const at = (w, minHours = 24) => seedStatus(w, { minHours, now: NOW });
const funded = (h) => ({ claimed: true, campaignId: 'c1', campaignStatus: 'running', transferStatus: 'funded', fundedAt: hoursAgo(h) });

test('a seed funded minHours ago is ready, to the hour', () => {
  assert.deepEqual(at(funded(24)), { key: 'ready', ready: true, rank: -1, label: 'ready', tone: 'in' });
  assert.equal(at(funded(300)).ready, true);
  assert.equal(at(funded(23.99)).ready, false);
});

test('ready follows the server minHours, not a fixed day', () => {
  assert.equal(at(funded(5), 4).ready, true);
  assert.equal(at(funded(30), 48).ready, false);
  assert.equal(at(funded(30), 48).label, 'aging · 18h left');
});

test('an aging seed says how many hours it still needs, never zero', () => {
  assert.equal(at(funded(1)).label, 'aging · 23h left');
  assert.equal(at(funded(23.9)).label, 'aging · 1h left');
  assert.equal(at(funded(0)).label, 'aging · 24h left');
  assert.equal(at(funded(1)).tone, 'wait');
});

test('ready is judged on the clock, not on the hour count the server sent earlier', () => {
  const stale = { ...funded(25), hoursSinceFunded: 20 };
  assert.equal(at(stale).ready, true);
});

test('with no readable funding time the hour count decides', () => {
  const w = { claimed: true, transferStatus: 'funded', fundedAt: null, hoursSinceFunded: 30 };
  assert.equal(at(w).ready, true);
  assert.equal(at({ ...w, hoursSinceFunded: 3 }).label, 'aging');
});

test('a deposit Relay has not filled yet is not funded, whatever the campaign does', () => {
  for (const campaignStatus of ['running', 'paused', 'halted', 'cancelled']) {
    const s = at({ claimed: true, campaignId: 'c1', campaignStatus, transferStatus: 'deposited', fundedAt: null });
    assert.equal(s.key, 'deposited');
    assert.equal(s.label, 'deposited · waiting for Relay');
    assert.equal(s.ready, false);
  }
});

test('a dry-run transfer is simulated, never ready', () => {
  const s = at({ claimed: true, campaignId: 'c1', campaignStatus: 'complete', transferStatus: 'simulated', fundedAt: null });
  assert.equal(s.label, 'simulated · dry run');
  assert.equal(s.ready, false);
});

test('an abandoned transfer is failed, even in a running campaign', () => {
  const s = at({ claimed: true, campaignId: 'c1', campaignStatus: 'running', transferStatus: 'abandoned' });
  assert.equal(s.label, 'failed · never funded');
  assert.equal(s.tone, 'part');
});

test('an unfunded seed takes its campaign status', () => {
  const w = (campaignStatus) => ({ claimed: true, campaignId: 'c1', campaignStatus, transferStatus: 'pending' });
  assert.equal(at(w('cancelled')).label, 'cancelled · never funded');
  assert.equal(at(w('halted')).label, 'campaign halted');
  assert.equal(at(w('paused')).label, 'campaign paused');
  assert.equal(at(w('running')).label, 'waiting');
});

test('a seed no campaign holds says so; a claimed one is never shown as free', () => {
  assert.equal(at({ claimed: false, campaignId: null }).label, 'not in a campaign');
  assert.equal(at({ claimed: true, campaignId: null, campaignStatus: null }).label, 'waiting');
  assert.equal(at(undefined).label, 'not in a campaign');
});

test('the not-ready order puts what needs a decision first', () => {
  const list = [
    { id: 'free', claimed: false },
    { id: 'aging', ...funded(2) },
    { id: 'failed', claimed: true, campaignId: 'c', transferStatus: 'abandoned' },
    { id: 'dep', claimed: true, campaignId: 'c', transferStatus: 'deposited' },
    { id: 'halted', claimed: true, campaignId: 'c', campaignStatus: 'halted', transferStatus: 'pending' },
    { id: 'free2', claimed: false },
  ];
  const ordered = orderByStatus(list, (w) => at(w)).map((w) => w.id);
  assert.deepEqual(ordered, ['failed', 'halted', 'dep', 'aging', 'free', 'free2']);
  assert.equal(list[0].id, 'free');
});

test('counts per status, and every status has a word', () => {
  const list = [{ claimed: false }, { claimed: false }, funded(1)];
  const counts = statusCounts(list, (w) => at(w));
  assert.deepEqual(counts, { unassigned: 2, aging: 1 });
  const words = new Set(STATUS_WORDS.map(([key]) => key));
  for (const key of ['failed', 'cancelled', 'halted', 'paused', 'simulated', 'deposited', 'aging', 'waiting', 'unassigned']) {
    assert.ok(words.has(key), key);
  }
});
