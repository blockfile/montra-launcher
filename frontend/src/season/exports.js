import { XLSX_MIME, buildXlsx } from '../components/xlsx.js';
import * as season from './api.js';
import { seasonExportName, handoffExportName } from './exportName.js';
import {
  HANDOFF_KEYS_WIDTHS,
  HANDOFF_WIDTHS,
  SEASON_XLSX_WIDTHS,
  handoffKeyRows,
  handoffRows,
  seasonXlsxRows,
  toCsv,
} from './backupRows.js';

/**
 * The Season tab's file downloads. Keys go straight from the response into a Blob and
 * never touch the DOM: anything rendered on screen can be photographed or left open.
 */

function save(body, type, name) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Download private keys of this tab's wallets (funding and seed wallets only), and have
 * the server record them as backed up: a campaign funds no wallet without that record.
 *
 *   fundersOnly     the funding wallets, no seeds
 *   walletIds       exactly these wallets
 *   minAgeDays      seeds funded at least this many days ago
 *   includeFunders  with the two seed shapes above: the funding wallets too
 *   format          'json' | 'xlsx'
 *
 * The name is read off the wallets the server RETURNED, not off the request.
 */
export async function downloadSeasonBackup({ fundersOnly = false, walletIds = null, minAgeDays = 0, includeFunders = false, format = 'json' } = {}) {
  const ids = Array.isArray(walletIds) && walletIds.length ? walletIds : null;
  const body = {};
  if (fundersOnly) body.fundersOnly = true;
  else if (ids) body.walletIds = ids;
  else {
    if (minAgeDays) body.minAgeDays = minAgeDays;
    if (includeFunders) body.includeFunders = true;
  }

  const data = await season.backup(body);
  const xlsx = format === 'xlsx';
  const qualifier = fundersOnly ? '' : ids ? 'selected' : minAgeDays ? `seasoned-${minAgeDays}d` : '';
  const name = seasonExportName({ wallets: data.wallets, qualifier, ext: xlsx ? 'xlsx' : 'json', date: new Date(data.exportedAt) });
  if (xlsx) save(buildXlsx(seasonXlsxRows(data.wallets), { sheetName: 'Season wallets', colWidths: SEASON_XLSX_WIDTHS }), XLSX_MIME, name);
  else save(JSON.stringify(data, null, 2), 'application/json', name);
  return { count: data.wallets.length, name };
}

/** The hand-off record without keys: addresses, tabs and times. */
export function downloadHandoffs(rows, { filter = '', format = 'csv' } = {}) {
  const name = handoffExportName({ count: rows.length, filter, ext: format });
  const table = handoffRows(rows);
  if (format === 'xlsx') save(buildXlsx(table, { sheetName: 'Handoffs', colWidths: HANDOFF_WIDTHS }), XLSX_MIME, name);
  else save(toCsv(table), 'text/csv', name);
  return { count: rows.length, name };
}

/**
 * The private keys of wallets another tab claimed. Answers { count, name, missing }; with
 * no key found it writes no file and `name` is null.
 */
export async function downloadHandoffKeys(rows, { filter = '', format = 'json' } = {}) {
  const data = await season.handoffKeys(rows.map((g) => g.id));
  const missing = data.missing || [];
  if (!data.wallets.length) return { count: 0, name: null, missing };
  const xlsx = format === 'xlsx';
  const name = handoffExportName({ count: data.wallets.length, filter, keys: true, ext: xlsx ? 'xlsx' : 'json', date: new Date(data.exportedAt) });
  if (xlsx) save(buildXlsx(handoffKeyRows(data.wallets), { sheetName: 'Handoff keys', colWidths: HANDOFF_KEYS_WIDTHS }), XLSX_MIME, name);
  else save(JSON.stringify(data, null, 2), 'application/json', name);
  return { count: data.wallets.length, name, missing };
}
