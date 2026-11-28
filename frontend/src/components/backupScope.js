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

/**
 * Throws unless the backend's answer is for the scope that was asked: the file must never hold the
 * other scope's keys. The label is not taken on trust: every wallet in the answer must carry one of
 * the scope's two roles. Called before any file is built, so a refusal saves nothing.
 */
export function checkBackupScope(data, scope) {
  assertBackupScope(scope);
  if (data?.walletScope !== scope) {
    throw new Error(
      `the backup came back for the ${data?.walletScope ?? 'unknown'} scope, not ${scope}: nothing was saved`
    );
  }
  if (!Array.isArray(data.wallets)) throw new Error('the backup came back with no list of wallets: nothing was saved');
  const { source, targets } = scopeOf(scope);
  const stray = data.wallets.find((w) => w?.role !== source && w?.role !== targets);
  if (stray) {
    throw new Error(
      `the ${scope} backup came back holding a wallet with role ${JSON.stringify(stray?.role ?? null)}, ` +
        `not ${source} or ${targets}: nothing was saved`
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
 *   { role }      — one tier: 'dev' or 'bundle' on launch, 'source' or 'dest' on
 *                   transfer. Any other role matches nothing.
 *   neither       — every wallet of the scope.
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
 * The two sentences the key-export dialog shows before the operator types
 * EXPORT: the title (how many, which tier) and what the file covers. Pure and
 * per scope, so a transfer dialog can never describe launch wallets.
 *
 * kind: 'all' | 'role' | 'selected'. role matters for 'role' only.
 */
export function describeBackup({ scope, kind, count, tabCount = count, role = null }) {
  assertBackupScope(scope);
  const plural = count === 1 ? '' : 's';
  if (scope === 'transfer') {
    const word = role === 'source' ? 'source' : role === 'dest' ? 'destination' : role || '';
    if (kind === 'selected') {
      return {
        title: `This downloads the PRIVATE KEY of ${count} selected wallet${plural}.`,
        covers: `It is only the ${count} wallet${plural} you ticked — ${tabCount - count} other source or destination wallet(s) are NOT in this file.`,
      };
    }
    if (kind === 'role') {
      return {
        title: `This downloads the PRIVATE KEY of ${count} ${word} wallet${plural}.`,
        covers:
          role === 'source'
            ? 'It is the source wallet only — no destination wallets.'
            : 'It is the destination wallets only — the source wallet is not in this file.',
      };
    }
    return {
      title: `This downloads the PRIVATE KEY of all ${count} wallet${plural}.`,
      covers:
        "It is the source wallet and the destination wallets. The Launch tab's wallets are NOT in this file — back them up from the Launch tab.",
    };
  }
  const word = tierWord(role);
  if (kind === 'selected') {
    return {
      title: `This downloads the PRIVATE KEY of ${count} selected wallet${plural}.`,
      covers: `It is only the ${count} wallet${plural} you ticked — ${tabCount - count} other wallet(s) are NOT in this file.`,
    };
  }
  if (kind === 'role') {
    return {
      title: `This downloads the PRIVATE KEY of ${count} ${word} wallet${plural}.`,
      covers:
        word === 'dev'
          ? 'It is the dev wallet only — no bundle wallets.'
          : 'It is the bundle wallets only — the dev wallet is not in this file.',
    };
  }
  // Not "every wallet on this account": the Transfer tab's keys are a separate file.
  return {
    title: `This downloads the PRIVATE KEY of all ${count} wallet${plural}.`,
    covers:
      "It is the dev wallet and the bundle wallets. The Transfer tab's source and destination wallets are NOT in this file — back them up from the Transfer tab.",
  };
}

/**
 * The filename of a key export: {count}pcs-MONTRA-{what}-{date}.{ext},
 * e.g. 25pcs-MONTRA-bundle-wallets-2026-09-11.xlsx.
 *
 * `what` comes from what the file HOLDS, not from what was asked for: when every
 * wallet in it has the same role it is that role's word; a mixed file names its
 * scope ("launch-wallets", "transfer-wallets"), never "all", because neither
 * tab's file holds the other tab's keys. A selected launch file is plain
 * "selected-wallets". A narrowed export keeps its qualifier in front ("selected").
 *
 * `scope` is required, like everywhere else on the key-export path: no caller
 * gets a name by leaving it out.
 *
 * NOT tierWord. That hands an unknown role back raw, which a dialog sentence can
 * survive and a filename cannot. Only the scope's own roles ever become a word.
 *
 * The date is UTC, like the exportedAt it is normally handed.
 */
export function backupFileName({ wallets = [], qualifier = '', ext = 'json', date = new Date(), scope } = {}) {
  assertBackupScope(scope);
  const list = wallets || [];
  const held = new Set(list.map((w) => w?.role));
  const only = held.size === 1 ? [...held][0] : undefined;
  const transfer = scope === 'transfer';
  const kind = transfer
    ? only === 'source'
      ? 'source'
      : only === 'dest'
        ? 'destination'
        : ''
    : only === 'dev'
      ? 'dev'
      : only === 'bundle'
        ? 'bundle'
        : '';
  const noun = list.length === 1 ? 'wallet' : 'wallets';
  // A mixed file names its scope: "transfer-wallets" (also when selected), and
  // "launch-wallets" for a full launch export.
  const lead = kind ? qualifier : transfer ? [qualifier, 'transfer'].filter(Boolean).join('-') : qualifier || 'launch';
  const what = [lead, kind, noun].filter(Boolean).join('-');
  return `${list.length}pcs-MONTRA-${what}-${date.toISOString().slice(0, 10)}.${ext}`;
}
