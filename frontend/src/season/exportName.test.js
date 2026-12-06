import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoffExportName, handoffTag, seasonExportName } from './exportName.js';

const DAY = new Date('2026-12-06T12:00:00Z');
const w = (role, n) => Array.from({ length: n }, () => ({ role }));

test('a single-role file is named by that role, counted', () => {
  assert.equal(seasonExportName({ wallets: w('funder', 100), date: DAY }), '100pcs-SEASON-funding-wallets-2026-12-06.json');
  assert.equal(seasonExportName({ wallets: w('seed', 495), date: DAY }), '495pcs-SEASON-seed-wallets-2026-12-06.json');
});

test('a qualifier leads; the contents still decide the kind', () => {
  assert.equal(
    seasonExportName({ wallets: w('seed', 495), qualifier: 'selected', date: DAY }),
    '495pcs-SEASON-selected-seed-wallets-2026-12-06.json'
  );
  assert.equal(
    seasonExportName({ wallets: w('seed', 200), qualifier: 'seasoned-1d', date: DAY }),
    '200pcs-SEASON-seasoned-1d-seed-wallets-2026-12-06.json'
  );
  // A narrowed export that also holds a funding wallet must not claim "seed".
  assert.equal(
    seasonExportName({ wallets: [...w('seed', 2), ...w('funder', 1)], qualifier: 'selected', date: DAY }),
    '3pcs-SEASON-selected-wallets-2026-12-06.json'
  );
  assert.equal(
    seasonExportName({ wallets: [...w('seed', 200), ...w('funder', 100)], qualifier: 'seasoned-7d', date: DAY }),
    '300pcs-SEASON-seasoned-7d-wallets-2026-12-06.json'
  );
});

test('a mixed file with no narrowing is all-wallets', () => {
  const full = [...w('funder', 100), ...w('seed', 495)];
  assert.equal(seasonExportName({ wallets: full, date: DAY }), '595pcs-SEASON-all-wallets-2026-12-06.json');
});

test('one wallet is singular, and the extension and suffix are carried', () => {
  assert.equal(seasonExportName({ wallets: w('funder', 1), date: DAY }), '1pcs-SEASON-funding-wallet-2026-12-06.json');
  assert.equal(
    seasonExportName({ wallets: w('seed', 1), qualifier: 'seasoned-3d', ext: 'xlsx', date: DAY }),
    '1pcs-SEASON-seasoned-3d-seed-wallet-2026-12-06.xlsx'
  );
  assert.equal(
    seasonExportName({ wallets: w('seed', 4), suffix: 'batch2', date: DAY }),
    '4pcs-SEASON-seed-wallets-batch2-2026-12-06.json'
  );
});

test('a role this tab does not own never becomes a word', () => {
  assert.equal(seasonExportName({ wallets: w('bundle', 2), date: DAY }), '2pcs-SEASON-all-wallets-2026-12-06.json');
  assert.equal(seasonExportName({ wallets: w(undefined, 2), date: DAY }), '2pcs-SEASON-all-wallets-2026-12-06.json');
});

test('the hand-off record is named for its count, its filter and whether it holds keys', () => {
  assert.equal(handoffExportName({ count: 39, date: DAY }), '39pcs-SEASON-handoffs-2026-12-06.csv');
  assert.equal(handoffExportName({ count: 35, filter: 'Launch', ext: 'xlsx', date: DAY }), '35pcs-SEASON-handoffs-launch-2026-12-06.xlsx');
  assert.equal(
    handoffExportName({ count: 4, filter: 'transfer', keys: true, ext: 'json', date: DAY }),
    '4pcs-SEASON-handoffs-transfer-keys-2026-12-06.json'
  );
});

test('a filter becomes a short filename-safe tag', () => {
  assert.equal(handoffTag(' 0xAb/..\\cd '), '0xabcd');
  assert.equal(handoffTag('a'.repeat(40)).length, 12);
  assert.equal(handoffTag(''), '');
});
