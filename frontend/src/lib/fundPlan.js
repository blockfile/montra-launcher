import units from '../../../shared/units.js';
const { parseUnits, formatUnits } = units;

// An amount worth sending: any non-zero digit. Text that is not a number at all
// is kept on purpose, so the total and the server both say so instead of the row
// silently vanishing from the run.
const isSet = (text) => /[1-9]/.test(String(text || ''));

/**
 * Split a total over `count` wallets in base units. The parts add up exactly;
 * the remainder lands on the last wallet.
 */
export function splitEvenly(totalText, count, decimals) {
  if (!count) return [];
  const total = parseUnits(totalText || '0', decimals);
  const each = total / BigInt(count);
  const parts = Array.from({ length: count }, () => each);
  parts[count - 1] += total - each * BigInt(count);
  return parts.map((p) => formatUnits(p, decimals, decimals));
}

/**
 * The fund body's `targets`: one per wallet with a HYPE or quote amount to send.
 * With `erc20: false` the quote field is dropped BEFORE the filter, so a stale
 * quote amount cannot keep an otherwise empty row in the run. Omitted, the quote is kept.
 */
export function fundRows(wallets, entries, { erc20 = true } = {}) {
  return wallets
    .map((w) => {
      const e = (entries && entries[w.id]) || {};
      return { walletId: w.id, hype: e.hype || '', quote: erc20 ? e.quote || '' : '' };
    })
    .filter((r) => isSet(r.hype) || isSet(r.quote));
}

/** Totals of the targets in base units. Throws on an amount that is not a number. */
export function fundTotals(targets, decimals) {
  let hype = 0n;
  let quote = 0n;
  for (const t of targets) {
    hype += parseUnits(t.hype || '0', 18);
    quote += parseUnits(t.quote || '0', decimals);
  }
  return { hype, quote };
}
