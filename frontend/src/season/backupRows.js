import { daysSince } from './time.js';

/**
 * The spreadsheet form of a Season tab key export.
 *
 * It leads with PUBLIC ADDRESS and PRIVATE KEY, the two columns the other tabs' XLSX
 * export has, so the files read the same across tabs. Then what this tab's file exists
 * to carry: the wallet's type and when it was funded. A seed's value is its age, counted
 * from the moment Relay filled its transfer, and a sheet of keys without it is how an
 * operator reaches for a wallet funded yesterday believing it is a week old.
 *
 * Every cell is a string. The XLSX writer stores strings as text, so a key or an address
 * can never be reinterpreted as a number; a missing funding date is blank, never "null".
 * Pure: no DOM, no fetch, so `node --test` can check the column order.
 */
export const SEASON_XLSX_HEADER = ['Public address', 'Private key', 'Type', 'Funded at', 'Days since funded'];
export const SEASON_XLSX_WIDTHS = [46, 70, 12, 26, 18];

const TYPE = { funder: 'funding', seed: 'seed' };
const text = (v) => String(v ?? '');

/** Rows for the wallets of POST /season/wallets/backup. */
export function seasonXlsxRows(wallets) {
  return [
    SEASON_XLSX_HEADER,
    ...wallets.map((w) => [
      text(w.address),
      text(w.privateKey),
      TYPE[w.role] || text(w.role),
      w.fundedAt ? text(w.fundedAt) : '',
      w.daysSinceFunded === null || w.daysSinceFunded === undefined ? '' : text(w.daysSinceFunded),
    ]),
  ];
}

/** Where a claimed seed went, in the words the tabs carry. */
export const HANDOFF_TAB = { launch: 'Launch', transfer: 'Transfer' };
export const tabWord = (to) => HANDOFF_TAB[to] || 'unknown';

export const HANDOFF_KEYS_HEADER = [...SEASON_XLSX_HEADER, 'Handed off at'];
export const HANDOFF_KEYS_WIDTHS = [...SEASON_XLSX_WIDTHS, 26];

/**
 * Rows for the wallets of POST /season/handoffs/keys: the same five columns, the type
 * naming the tab that claimed the wallet, then the hand-off time. The route sends no
 * day count, so it is taken here from `fundedAt` against `now`.
 */
export function handoffKeyRows(wallets, now = Date.now()) {
  return [
    HANDOFF_KEYS_HEADER,
    ...wallets.map((w) => {
      const days = daysSince(w.fundedAt, now);
      return [
        text(w.address),
        text(w.privateKey),
        `handed off to ${tabWord(w.to)}`,
        w.fundedAt ? text(w.fundedAt) : '',
        days === null ? '' : text(days),
        text(w.handedOffAt),
      ];
    }),
  ];
}

/** The hand-off record without keys: address, tab, hand-off time, funding time. */
export const HANDOFF_HEADER = ['Address', 'Tab', 'Handed off at', 'Funded at'];
export const HANDOFF_WIDTHS = [46, 12, 26, 26];

export function handoffRows(graduated) {
  return [HANDOFF_HEADER, ...graduated.map((g) => [text(g.address), tabWord(g.to), text(g.at), g.fundedAt ? text(g.fundedAt) : ''])];
}

/** One CSV cell, quoted only when it has to be. */
const csvCell = (v) => {
  const s = text(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rows (header first) as CSV text. */
export function toCsv(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}
