import units from '../../../shared/units.js';

const { parseUnits } = units;

/**
 * Per-row decimal inputs as base-unit strings. An empty entry is '0'; one that
 * cannot be parsed also counts as skipped ('0'), never a throw.
 */
export function toBaseUnits(values, decimals = 18) {
  return (Array.isArray(values) ? values : []).map((v) => {
    try {
      return parseUnits(String(v || '0').trim() || '0', decimals).toString();
    } catch {
      return '0';
    }
  });
}

/**
 * What each wallet will actually be sent, in base-unit strings, in `wallets` order.
 * `exact` sends the typed amount; `topup` sends max(target - held, 0). Unparseable
 * or blank input is '0'. An unread `held` (null/undefined/'') is read as 0 held:
 * the safe reading for the source, since it can only overstate what leaves it.
 * `field` is 'hype' or 'quote'. Both the "Short by" alert and the From -> To line
 * use this, so they cannot disagree.
 */
export function sentAmounts({ mode, wallets, entries, decimals = 18, field = 'hype' }) {
  const typed = toBaseUnits(
    wallets.map((w) => (entries && entries[w.id] && entries[w.id][field]) || ''),
    decimals,
  );
  if (mode !== 'topup') return typed;
  return wallets.map((w, i) => {
    const raw = w[field];
    let held = 0n;
    try {
      held = raw === undefined || raw === null || raw === '' ? 0n : BigInt(raw);
    } catch {
      held = 0n;
    }
    const want = BigInt(typed[i]);
    return (want > held ? want - held : 0n).toString();
  });
}
