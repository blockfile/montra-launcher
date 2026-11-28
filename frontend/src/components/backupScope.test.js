import test from 'node:test';
import assert from 'node:assert/strict';

// What the key-export dialog says is in the file. The backend decides what the
// file HOLDS (backend/src/routes/wallets.js), but a dialog that names the wrong
// count on a key export is its own hazard: the operator's only check is the
// number they read before typing EXPORT.
import {
  assertBackupScope,
  backupFileName,
  checkBackupScope,
  describeBackup,
  resolveBackupScope,
  tabWallets,
  tierWord,
} from './backupScope.js';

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
  const { kind, wallets, tabCount } = resolveBackupScope(ALL, { scope: 'launch' });
  assert.equal(kind, 'all');
  assert.deepEqual(ids(wallets), ['1', '2', '3', '4']);
  assert.equal(tabCount, 4);
});

test('a role scope is one tier: the bundle without the dev wallet, and vice versa', () => {
  const bundleOnly = resolveBackupScope(ALL, { scope: 'launch', role: 'bundle' });
  assert.equal(bundleOnly.kind, 'role');
  assert.deepEqual(ids(bundleOnly.wallets), ['2', '3', '4']);

  const devOnly = resolveBackupScope(ALL, { scope: 'launch', role: 'dev' });
  assert.deepEqual(ids(devOnly.wallets), ['1']);

  // The total rides along either way, so a filtered dialog can say "N of M".
  assert.equal(bundleOnly.tabCount, 4);
  assert.equal(devOnly.tabCount, 4);
});

test('a role the console does not own resolves to nothing', () => {
  for (const role of ['legacy', 'other']) {
    assert.deepEqual(resolveBackupScope(ALL, { scope: 'launch', role }).wallets, []);
  }
});

test('a selection is exactly the ids ticked', () => {
  const { kind, wallets } = resolveBackupScope(ALL, { scope: 'launch', walletIds: ['2', '4'] });
  assert.equal(kind, 'selected');
  assert.deepEqual(ids(wallets), ['2', '4']);
});

test('a selection can never widen past the floor, even when a foreign id is named', () => {
  const { wallets } = resolveBackupScope(ALL, { scope: 'launch', walletIds: ['2', '5', '6'] });
  assert.deepEqual(ids(wallets), ['2'], 'the floor filter runs first');
});

test('an empty selection is empty, not everything', () => {
  // The failure mode worth naming: treating [] as "no filter" is how "export the
  // 0 wallets I ticked" becomes "export every wallet".
  assert.deepEqual(resolveBackupScope(ALL, { scope: 'launch', walletIds: [] }).wallets, []);
});

test('walletIds wins over role, so the two narrowings can never compound wrongly', () => {
  const { kind, wallets } = resolveBackupScope(ALL, { scope: 'launch', role: 'dev', walletIds: ['3'] });
  assert.equal(kind, 'selected');
  assert.deepEqual(ids(wallets), ['3']);
});

test('tabWallets and tierWord', () => {
  assert.equal(tabWallets(ALL, 'launch').length, 4);
  assert.equal(tabWallets([], 'launch').length, 0);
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
  const all = resolveBackupScope(TRANSFER_ALL, { scope: 'transfer' });
  assert.deepEqual(ids(all.wallets), ['d1', 'd2', 's']);
  assert.equal(all.tabCount, 3);
});

test('a launch role on the transfer scope matches nothing, and ids cannot widen it', () => {
  assert.deepEqual(resolveBackupScope(TRANSFER_ALL, { scope: 'transfer', role: 'dev' }).wallets, []);
  assert.deepEqual(ids(resolveBackupScope(TRANSFER_ALL, { scope: 'transfer', role: 'dest' }).wallets), ['d1', 'd2']);
  assert.deepEqual(ids(resolveBackupScope(TRANSFER_ALL, { scope: 'transfer', walletIds: ['s', '1'] }).wallets), ['s']);
});

test('the key-export path requires an explicit, known scope', () => {
  for (const bad of [undefined, null, '', 'Launch', 'both']) {
    assert.throws(() => tabWallets(ALL, bad), /scope/, `tabWallets(${bad})`);
    assert.throws(() => resolveBackupScope(ALL, { scope: bad }), /scope/, `resolve(${bad})`);
    assert.throws(() => assertBackupScope(bad), /scope/);
  }
  assert.throws(() => resolveBackupScope(ALL), /scope/);
  assert.throws(() => resolveBackupScope(ALL, { role: 'dev' }), /scope/);
  assert.equal(assertBackupScope('launch'), 'launch');
  assert.equal(assertBackupScope('transfer'), 'transfer');
});

test('a backup response is only accepted for the scope that was asked for', () => {
  assert.doesNotThrow(() => checkBackupScope({ walletScope: 'transfer' }, 'transfer'));
  assert.doesNotThrow(() => checkBackupScope({ walletScope: 'launch' }, 'launch'));
  assert.throws(() => checkBackupScope({ walletScope: 'launch' }, 'transfer'), /scope/);
  assert.throws(() => checkBackupScope({ walletScope: 'transfer' }, 'launch'), /scope/);
  assert.throws(() => checkBackupScope({}, 'launch'), /scope/);
  assert.throws(() => checkBackupScope(null, 'launch'), /scope/);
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

test('describeBackup: launch sentences are the original text', () => {
  const d = (kind, extra = {}) => describeBackup({ scope: 'launch', kind, count: 4, tabCount: 6, ...extra });
  assert.equal(d('all').title, 'This downloads the PRIVATE KEY of all 4 wallets.');
  assert.equal(d('all').covers, 'It is every wallet on this account: the dev wallet and the bundle wallets.');
  assert.equal(d('role', { role: 'dev', count: 1 }).covers, 'It is the dev wallet only — no bundle wallets.');
  assert.equal(d('role', { role: 'bundle' }).covers, 'It is the bundle wallets only — the dev wallet is not in this file.');
  assert.equal(d('role', { role: 'bundle' }).title, 'This downloads the PRIVATE KEY of 4 bundle wallets.');
  assert.equal(d('selected').covers, 'It is only the 4 wallets you ticked — 2 other wallet(s) are NOT in this file.');
});

test('describeBackup: no transfer sentence mentions dev or bundle', () => {
  const cases = [{ kind: 'all' }, { kind: 'role', role: 'source', count: 1 }, { kind: 'role', role: 'dest' }, { kind: 'selected' }];
  for (const c of cases) {
    const { title, covers } = describeBackup({ scope: 'transfer', count: 3, tabCount: 5, ...c });
    assert.doesNotMatch(title + covers, /dev|bundle|launch/i, JSON.stringify(c));
  }
  assert.equal(describeBackup({ scope: 'transfer', kind: 'all', count: 3 }).covers, 'It is the source wallet and the destination wallets.');
  assert.equal(describeBackup({ scope: 'transfer', kind: 'role', role: 'source', count: 1 }).covers, 'It is the source wallet only — no destination wallets.');
  assert.equal(describeBackup({ scope: 'transfer', kind: 'role', role: 'dest', count: 2 }).title, 'This downloads the PRIVATE KEY of 2 destination wallets.');
  assert.match(describeBackup({ scope: 'transfer', kind: 'selected', count: 2, tabCount: 5 }).covers, /3 other source or destination/);
  assert.throws(() => describeBackup({ kind: 'all', count: 1 }), /scope/);
});

test('backupFileName on transfer names its tier or its scope, never "all"', () => {
  const t = (wallets, qualifier = '') => backupFileName({ wallets, qualifier, date: DAY, scope: 'transfer' });
  assert.equal(t(w('dest', 3)), '3pcs-MONTRA-destination-wallets-2026-09-11.json');
  assert.equal(t(w('source', 1)), '1pcs-MONTRA-source-wallet-2026-09-11.json');
  assert.equal(t([...w('source', 1), ...w('dest', 2)]), '3pcs-MONTRA-transfer-wallets-2026-09-11.json');
  assert.equal(t(w('dest', 2), 'selected'), '2pcs-MONTRA-selected-destination-wallets-2026-09-11.json');
  assert.equal(t([...w('source', 1), ...w('dest', 2)], 'selected'), '3pcs-MONTRA-selected-transfer-wallets-2026-09-11.json');
  // launch is unchanged
  assert.equal(backupFileName({ wallets: w('dest', 2), date: DAY }), '2pcs-MONTRA-all-wallets-2026-09-11.json');
});
