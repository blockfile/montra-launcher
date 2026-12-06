// Durations and the few time formatters the Season panels share. Pure: no DOM, no fetch.

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** A count with its noun: "1 wallet", "3 wallets". */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A time as milliseconds, from an ISO string or a number; null when it is neither. */
export function toMs(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * How long ago, in the coarsest unit that is still true.
 *
 * A campaign sends about once an hour and the tab may be left open for weeks, so
 * a count alone cannot tell a quiet campaign from a stopped one. "34m ago" is
 * normal; "2.4 days ago" is a fault.
 */
export function ago(value, now = Date.now()) {
  const then = toMs(value);
  if (then === null) return null;
  const ms = Math.max(0, now - then);
  if (ms < MINUTE_MS) return 'just now';
  if (ms < HOUR_MS) return `${Math.round(ms / MINUTE_MS)}m ago`;
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)}h ${Math.floor((ms % HOUR_MS) / MINUTE_MS)}m ago`;
  return `${(ms / DAY_MS).toFixed(1)} days ago`;
}

/** A wall-clock time, with the date attached whenever it is not today. */
export function clock(value, now = Date.now()) {
  const ms = toMs(value);
  if (ms === null) return null;
  const at = new Date(ms);
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === new Date(now).toDateString()) return time;
  return `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
}

/** A gap in the unit it reads best in: "20 min", "4 h", "1 h 30 min". */
export function gapText(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const minutes = Math.round(n / MINUTE_MS);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Whole days since a time, floored: the figure a key export carries. Null when unknown. */
export function daysSince(value, now = Date.now()) {
  const then = toMs(value);
  if (then === null) return null;
  return Math.max(0, Math.floor((now - then) / DAY_MS));
}
