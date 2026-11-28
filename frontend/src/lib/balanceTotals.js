import { showUnits } from './amounts.js';

/**
 * The sum of one balance field across wallets, in base units.
 *
 * Balances arrive as base-unit strings and are added as BigInt, then formatted
 * once by the caller. A balance that was not read ('' / undefined / null) counts
 * as nothing, so one failed read cannot hide the rest, but `unread` says how many
 * were missing so the total is not presented as complete.
 */
export function sumBalances(rows, field) {
  let total = 0n;
  let unread = 0;
  for (const r of rows) {
    const v = r && r[field];
    if (v === undefined || v === null || v === '') unread += 1;
    else total += BigInt(v);
  }
  return { total, unread };
}

/**
 * A sumBalances result as the totals row shows it: { figure, note, partial }.
 *
 * A total that is missing balances is a floor, not a figure, so it is marked on
 * the figure itself ("≥ 1.25") and says how many it is missing ("(1 unread)").
 * A fully read total is the plain figure with no note, exactly as a row shows it.
 */
export function describeTotal({ total, unread }, decimals) {
  const shown = showUnits(total.toString(), decimals);
  if (!unread) return { figure: shown, note: '', partial: false };
  return { figure: `≥ ${shown}`, note: `(${unread} unread)`, partial: true };
}
