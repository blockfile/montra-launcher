import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HANDOFF_KEYS_HEADER,
  SEASON_XLSX_HEADER,
  handoffKeyRows,
  handoffRows,
  seasonXlsxRows,
  tabWord,
  toCsv,
} from './backupRows.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');

test('the sheet leads with address and key, then type and funding', () => {
  assert.deepEqual(SEASON_XLSX_HEADER, ['Public address', 'Private key', 'Type', 'Funded at', 'Days since funded']);
  const rows = seasonXlsxRows([
    { address: '0xaa', privateKey: '0x11', role: 'funder', fundedAt: null, daysSinceFunded: null },
    { address: '0xbb', privateKey: '0x22', role: 'seed', fundedAt: '2026-12-01T10:00:00.000Z', daysSinceFunded: 5 },
  ]);
  assert.deepEqual(rows[0], SEASON_XLSX_HEADER);
  assert.deepEqual(rows[1], ['0xaa', '0x11', 'funding', '', '']);
  assert.deepEqual(rows[2], ['0xbb', '0x22', 'seed', '2026-12-01T10:00:00.000Z', '5']);
});

test('every cell is a string, and zero days is "0", not blank', () => {
  const rows = seasonXlsxRows([{ address: '0xcc', privateKey: '0x33', role: 'seed', fundedAt: '2026-12-06T11:00:00Z', daysSinceFunded: 0 }]);
  assert.equal(rows[1][4], '0');
  for (const cell of rows.flat()) assert.equal(typeof cell, 'string');
});

test('an unknown role is passed through, a missing one is blank', () => {
  assert.equal(seasonXlsxRows([{ role: 'bundle' }])[1][2], 'bundle');
  assert.deepEqual(seasonXlsxRows([{}])[1], ['', '', '', '', '']);
});

test('hand-off keys carry the same five columns, the tab and the day count from fundedAt', () => {
  assert.deepEqual(HANDOFF_KEYS_HEADER.slice(0, 5), SEASON_XLSX_HEADER);
  const rows = handoffKeyRows(
    [
      { address: '0xaa', privateKey: '0x11', to: 'launch', handedOffAt: '2026-12-05T09:00:00.000Z', fundedAt: '2026-12-03T11:00:00.000Z' },
      { address: '0xbb', privateKey: '0x22', to: 'transfer', handedOffAt: '2026-12-05T09:00:00.000Z', fundedAt: null },
    ],
    NOW
  );
  assert.deepEqual(rows[1], ['0xaa', '0x11', 'handed off to Launch', '2026-12-03T11:00:00.000Z', '3', '2026-12-05T09:00:00.000Z']);
  assert.deepEqual(rows[2], ['0xbb', '0x22', 'handed off to Transfer', '', '', '2026-12-05T09:00:00.000Z']);
});

test('the record without keys holds no key column', () => {
  const rows = handoffRows([{ id: 'a', address: '0xaa', to: 'launch', at: '2026-12-05T09:00:00.000Z', fundedAt: '2026-12-03T11:00:00.000Z' }]);
  assert.deepEqual(rows[0], ['Address', 'Tab', 'Handed off at', 'Funded at']);
  assert.deepEqual(rows[1], ['0xaa', 'Launch', '2026-12-05T09:00:00.000Z', '2026-12-03T11:00:00.000Z']);
  assert.equal(tabWord('elsewhere'), 'unknown');
});

test('CSV quotes only the cells that need it', () => {
  assert.equal(toCsv([['a', 'b'], ['1,2', 'say "hi"']]), 'a,b\n"1,2","say ""hi"""');
});
