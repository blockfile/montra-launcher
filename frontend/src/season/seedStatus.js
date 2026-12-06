import { HOUR_MS } from './time.js';

/**
 * Where a seed wallet stands: the one question the seed table is organised by.
 *
 * READY is a wallet whose transfer Relay reported filled at least `minHours` ago,
 * the server's own rule (floor((now - fundedAt) / 1h) >= minHours). Everything
 * else is NOT READY and says why, which is the part an operator acts on.
 *
 *   ready       funded minHours or more ago
 *   aging       funded, not old enough yet, with the hours it still needs
 *   deposited   the deposit is mined and Relay has not reported the fill yet
 *   simulated   a dry run "sent" it: nothing was funded, and it stays claimed
 *   failed      its transfer was abandoned after the retries: never funded
 *   cancelled   unfunded, its campaign cancelled: it will never be funded
 *   halted /    unfunded, and the campaign holding it is stopped for now;
 *   paused      resuming it in step 4 funds it
 *   waiting     in a running campaign, its transfer not sent yet
 *   unassigned  no campaign holds it
 *
 * `wallet` is a seed row of GET /season/wallets. Ready is judged on the CLIENT
 * clock from `fundedAt`, not on the server's hoursSinceFunded: that is a count
 * taken when the list was last read, and the console stops reading once no
 * campaign runs. `tone` names the .fund-state modifier the row's chip uses.
 */

// Order inside "Not ready yet": the wallets that need a decision first, so five failed
// ones are never buried under six hundred fresh ones; then those closest to ready.
const RANK = { failed: 0, cancelled: 1, halted: 2, paused: 3, simulated: 4, deposited: 5, aging: 6, waiting: 7, unassigned: 8 };

export function seedStatus(wallet, { minHours = 24, now = Date.now() } = {}) {
  const w = wallet || {};
  const not = (key, label, tone = '') => ({ key, ready: false, rank: RANK[key], label, tone });

  if (w.fundedAt || w.transferStatus === 'funded') {
    const fundedAt = Date.parse(w.fundedAt || '');
    const needMs = minHours * HOUR_MS;
    // The hour count is only the fallback for a row with no readable funding time.
    const ready = Number.isFinite(fundedAt) ? now - fundedAt >= needMs : Number(w.hoursSinceFunded) >= minHours;
    if (ready) return { key: 'ready', ready: true, rank: -1, label: 'ready', tone: 'in' };
    const hoursLeft = Number.isFinite(fundedAt) ? Math.max(1, Math.ceil((fundedAt + needMs - now) / HOUR_MS)) : null;
    return not('aging', hoursLeft === null ? 'aging' : `aging · ${hoursLeft}h left`, 'wait');
  }

  // A deposit with Relay is watched whatever the campaign's status is.
  if (w.transferStatus === 'deposited') return not('deposited', 'deposited · waiting for Relay', 'wait');
  if (w.transferStatus === 'simulated') return not('simulated', 'simulated · dry run', 'part');
  if (w.transferStatus === 'abandoned') return not('failed', 'failed · never funded', 'part');
  if (!w.claimed && !w.campaignId) return not('unassigned', 'not in a campaign');
  switch (w.campaignStatus) {
    case 'cancelled':
      return not('cancelled', 'cancelled · never funded', 'part');
    case 'halted':
      return not('halted', 'campaign halted');
    case 'paused':
      return not('paused', 'campaign paused');
    default:
      return not('waiting', 'waiting', 'wait');
  }
}

/** The list in status order (see RANK); stable, and a copy: the input is not reordered. */
export function orderByStatus(list, statusOf) {
  return list
    .map((w, i) => ({ w, i, rank: statusOf(w).rank }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.w);
}

/** How many wallets are in each status: { unassigned: 600, failed: 5 }. */
export function statusCounts(list, statusOf) {
  const out = {};
  for (const w of list) {
    const { key } = statusOf(w);
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

/** The words the section header uses for each count, in display order. */
export const STATUS_WORDS = [
  ['failed', 'failed'],
  ['cancelled', 'cancelled'],
  ['halted', 'halted'],
  ['paused', 'paused'],
  ['simulated', 'simulated'],
  ['deposited', 'waiting for Relay'],
  ['aging', 'aging'],
  ['waiting', 'waiting'],
  ['unassigned', 'not in a campaign'],
];
