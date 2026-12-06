/**
 * The filename of a Season tab export: {count}pcs-SEASON-{what}[-{suffix}]-{date}.{ext},
 * e.g. 100pcs-SEASON-funding-wallets-2026-12-06.json.
 *
 * `what` comes from what the file HOLDS, not from what was asked for: when every
 * wallet in it has the same role it is that role's word; a mixed file is plain
 * "wallets", or "all-wallets" when nothing narrowed it. A narrowed export keeps its
 * qualifier in front ("selected", "seasoned-1d"). A name built from the request
 * alone can claim "seed" for a file that carries a funding wallet's key.
 *
 * Pure: no fetch, no DOM, so `node --test` can import it.
 */
const ROLE_WORD = { funder: 'funding', seed: 'seed' };

const day = (date) => date.toISOString().slice(0, 10);

export function seasonExportName({ wallets = [], qualifier = '', suffix = '', ext = 'json', date = new Date() } = {}) {
  const roles = new Set(wallets.map((w) => w?.role));
  const kind = roles.size === 1 ? ROLE_WORD[[...roles][0]] || '' : '';
  const noun = wallets.length === 1 ? 'wallet' : 'wallets';
  const what = [qualifier || (kind ? '' : 'all'), kind, noun].filter(Boolean).join('-');
  return `${wallets.length}pcs-SEASON-${what}${suffix ? `-${suffix}` : ''}-${day(date)}.${ext}`;
}

/** A filter typed over the hand-off record, as a filename-safe tag ("launch"), or ''. */
export function handoffTag(filter) {
  return String(filter || '').replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase();
}

/**
 * The filename of a hand-off record export. `keys: true` marks the file that
 * carries private keys, so the two can never be mistaken for one another.
 */
export function handoffExportName({ count = 0, filter = '', keys = false, ext = 'csv', date = new Date() } = {}) {
  const tag = handoffTag(filter);
  return `${count}pcs-SEASON-handoffs${tag ? `-${tag}` : ''}${keys ? '-keys' : ''}-${day(date)}.${ext}`;
}
