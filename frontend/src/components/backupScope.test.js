import test from 'node:test';
import assert from 'node:assert/strict';

// What the key-export dialog says is in the file. The backend decides what the
// file HOLDS (backend/src/routes/wallets.js), but a dialog that names the wrong
// count on a key export is its own hazard: the operator's only check is the
// number they read before typing EXPORT.
import { backupFileName, resolveBackupScope, tabWallets, tierWord } from './backupScope.js';

// The list as GET /wallets returns it, plus two roles no Montra keystore holds.
const ALL = [
  { id: '1', role: 'dev' },
  { id: '2', role: 'bundle' },
  { id: '3', role: 'bundle' },
  { id: '4', role: 'bundle' },
  { id: '5', role: 'legacy' },
  { id: '6', role: 'other' },
];

const ids = (list) => list.map((w) => w.id).sort();

test('a backup covers the dev and bundle wallets only', () => {
  const { kind, wallets, tabCount } = resolveBackupScope(ALL);
  assert.equal(kind, 'all');
  assert.deepEqual(ids(wallets), ['1', '2', '3', '4']);
  assert.equal(tabCount, 4);
});

test('a role scope is one tier: the bundle without the dev wallet, and vice versa', () => {
  const bundleOnly = resolveBackupScope(ALL, { role: 'bundle' });
  assert.equal(bundleOnly.kind, 'role');
  assert.deepEqual(ids(bundleOnly.wallets), ['2', '3', '4']);

  const devOnly = resolveBackupScope(ALL, { role: 'dev' });
  assert.deepEqual(ids(devOnly.wallets), ['1']);

  // The total rides along either way, so a filtered dialog can say "N of M".
  assert.equal(bundleOnly.tabCount, 4);
  assert.equal(devOnly.tabCount, 4);
});

test('a role the console does not own resolves to nothing', () => {
  for (const role of ['legacy', 'other']) {
    assert.deepEqual(resolveBackupScope(ALL, { role }).wallets, []);
  }
});

test('a selection is exactly the ids ticked', () => {
  const { kind, wallets } = resolveBackupScope(ALL, { walletIds: ['2', '4'] });
  assert.equal(kind, 'selected');
  assert.deepEqual(ids(wallets), ['2', '4']);
});

test('a selection can never widen past the floor, even when a foreign id is named', () => {
  const { wallets } = resolveBackupScope(ALL, { walletIds: ['2', '5', '6'] });
  assert.deepEqual(ids(wallets), ['2'], 'the floor filter runs first');
});

test('an empty selection is empty, not everything', () => {
  // The failure mode worth naming: treating [] as "no filter" is how "export the
  // 0 wallets I ticked" becomes "export every wallet".
  assert.deepEqual(resolveBackupScope(ALL, { walletIds: [] }).wallets, []);
});

test('walletIds wins over role, so the two narrowings can never compound wrongly', () => {
  const { kind, wallets } = resolveBackupScope(ALL, { role: 'dev', walletIds: ['3'] });
  assert.equal(kind, 'selected');
  assert.deepEqual(ids(wallets), ['3']);
});

test('tabWallets and tierWord', () => {
  assert.equal(tabWallets(ALL).length, 4);
  assert.equal(tabWallets([]).length, 0);
  assert.equal(tierWord('bundle'), 'bundle');
  assert.equal(tierWord('dev'), 'dev');
});

// The transfer scope has its own two roles; the launch roles match nothing there.

const TRANSFER_ALL = [
  { id: 's', role: 'source' },
  { id: 'd1', role: 'dest' },
  { id: 'd2', role: 'dest' },
  { id: '1', role: 'dev' },
  { id: '2', role: 'bundle' },
];

test('the transfer scope covers source and dest only', () => {
  assert.deepEqual(ids(tabWallets(TRANSFER_ALL, 'transfer')), ['d1', 'd2', 's']);
  assert.deepEqual(ids(tabWallets(TRANSFER_ALL, 'launch')), ['1', '2']);
  assert.deepEqual(ids(tabWallets(TRANSFER_ALL)), ['1', '2']);
  const all = resolveBackupScope(TRANSFER_ALL, { scope: 'transfer' });
  assert.deepEqual(ids(all.wallets), ['d1', 'd2', 's']);
  assert.equal(all.tabCount, 3);
});

test('a launch role on the transfer scope matches nothing, and ids cannot widen it', () => {
  assert.deepEqual(resolveBackupScope(TRANSFER_ALL, { scope: 'transfer', role: 'dev' }).wallets, []);
  assert.deepEqual(ids(resolveBackupScope(TRANSFER_ALL, { scope: 'transfer', role: 'dest' }).wallets), ['d1', 'd2']);
  assert.deepEqual(ids(resolveBackupScope(TRANSFER_ALL, { scope: 'transfer', walletIds: ['s', '1'] }).wallets), ['s']);
});

// The file's name: what it holds, counted.
//
// The name outlives the dialog (a file on a USB stick is known by its name
// alone), so it is read from the wallets the backend actually RETURNED, never
// from the scope that was asked for.

const DAY = new Date('2026-09-11T12:00:00Z');
const w = (role, n) => Array.from({ length: n }, () => ({ role }));

test('a single-role file is named by that role, counted', () => {
  assert.equal(
    backupFileName({ wallets: w('bundle', 25), ext: 'xlsx', date: DAY }),
    '25pcs-MONTRA-bundle-wallets-2026-09-11.xlsx'
  );
});

test('a qualifier leads; the contents still decide the kind', () => {
  assert.equal(
    backupFileName({ wallets: w('bundle', 3), qualifier: 'selected', ext: 'csv', date: DAY }),
    '3pcs-MONTRA-selected-bundle-wallets-2026-09-11.csv'
  );
  // Ticked rows spanning both tiers name no tier: "selected" and nothing more.
  assert.equal(
    backupFileName({ wallets: [...w('dev', 1), ...w('bundle', 2)], qualifier: 'selected', date: DAY }),
    '3pcs-MONTRA-selected-wallets-2026-09-11.json'
  );
});

test('a mixed file with no narrowing is all-wallets', () => {
  assert.equal(
    backupFileName({ wallets: [...w('dev', 1), ...w('bundle', 5)], date: DAY }),
    '6pcs-MONTRA-all-wallets-2026-09-11.json'
  );
});

test('one wallet is singular', () => {
  assert.equal(backupFileName({ wallets: w('dev', 1), date: DAY }), '1pcs-MONTRA-dev-wallet-2026-09-11.json');
});

test('a role the console does not own never becomes a word', () => {
  // tierWord hands an unknown role back raw; a filename must not.
  const name = backupFileName({ wallets: w('legacy', 2), date: DAY });
  assert.equal(name, '2pcs-MONTRA-all-wallets-2026-09-11.json');
  assert.doesNotMatch(name, /legacy/);
});
