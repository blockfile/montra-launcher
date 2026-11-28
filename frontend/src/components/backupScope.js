/**
 * Which wallets a key export actually covers.
 *
 * Its own module, and pure, because it is the thing that has to be RIGHT: the
 * backend decides what the file contains; this decides what the DIALOG SAYS the
 * file contains, and a dialog that names the wrong count on a key export is its
 * own hazard. The two are deliberately not shared.
 *
 * THE SCOPE'S TWO ROLES ARE THE FLOOR (dev and bundle for launch, source and dest for transfer). `role` and `walletIds` only ever
 * narrow it, so no argument shape can widen the answer to another wallet.
 */

import { scopeOf } from '../lib/scopes.js';

/**
 * The key-export path never defaults its scope: a forgotten scope would put one
 * tab's keys in a file while the dialog describes the other tab's.
 */
export function assertBackupScope(scope) {
  if (scope !== 'launch' && scope !== 'transfer') {
    throw new Error(`a key export needs a scope ('launch' or 'transfer'), got ${JSON.stringify(scope)}`);
  }
  return scope;
}

/** Throws unless the backend's answer is for the scope that was asked: the file must never hold the other scope's keys. */
export function checkBackupScope(data, scope) {
  assertBackupScope(scope);
  if (data?.walletScope !== scope) {
    throw new Error(
      `the backup came back for the ${data?.walletScope ?? 'unknown'} scope, not ${scope}: nothing was saved`
    );
  }
}

/** Every wallet one scope owns: launch's dev and bundle wallets, or transfer's source and dest. */
export function tabWallets(wallets, scope) {
  assertBackupScope(scope);
  const { source, targets } = scopeOf(scope);
  return (wallets || []).filter((w) => w?.role === source || w?.role === targets);
}

/**
 * The wallets one export covers, and what KIND of export it is.
 *
 *   { walletIds } — exactly those, intersected with the floor (wins over role).
 *                   An empty array is a real, empty selection: treating it as
 *                   "all" is how a scoped export quietly becomes a whole one.
 *   { role }      — one tier: 'dev' or 'bundle'. Any other role matches nothing.
 *   neither       — every wallet.
 *
 * Returns { kind, wallets, tabCount } — tabCount is the floor's size, so a
 * filtered dialog can say "N of M" without recomputing it.
 */
export function resolveBackupScope(wallets, { scope, role = null, walletIds = null } = {}) {
  const tab = tabWallets(wallets, scope);
  if (Array.isArray(walletIds)) {
    const wanted = new Set(walletIds.map(String));
    return { kind: 'selected', wallets: tab.filter((w) => wanted.has(String(w.id))), tabCount: tab.length };
  }
  if (role) {
    return { kind: 'role', wallets: tab.filter((w) => w.role === role), tabCount: tab.length };
  }
  return { kind: 'all', wallets: tab, tabCount: tab.length };
}

/** The word the dialog uses for a tier. */
export function tierWord(role) {
  if (role === 'dev') return 'dev';
  if (role === 'bundle') return 'bundle';
  return role || '';
}

/**
 * The filename of a key export: {count}pcs-MONTRA-{what}-{date}.{ext},
 * e.g. 25pcs-MONTRA-bundle-wallets-2026-09-11.xlsx.
 *
 * `what` comes from what the file HOLDS, not from what was asked for: when every
 * wallet in it has the same role it is that role's word; a mixed file is plain
 * "wallets", or "all-wallets" when nothing narrowed it. A narrowed export keeps
 * its qualifier in front ("selected").
 *
 * NOT tierWord. That hands an unknown role back raw, which a dialog sentence can
 * survive and a filename cannot. Only dev and bundle ever become a word.
 *
 * The date is UTC, like the exportedAt it is normally handed.
 */
export function backupFileName({ wallets = [], qualifier = '', ext = 'json', date = new Date() } = {}) {
  const list = wallets || [];
  const held = new Set(list.map((w) => w?.role));
  const only = held.size === 1 ? [...held][0] : undefined;
  const kind = only === 'dev' ? 'dev' : only === 'bundle' ? 'bundle' : '';
  const noun = list.length === 1 ? 'wallet' : 'wallets';
  const what = [qualifier || (kind ? '' : 'all'), kind, noun].filter(Boolean).join('-');
  return `${list.length}pcs-MONTRA-${what}-${date.toISOString().slice(0, 10)}.${ext}`;
}
