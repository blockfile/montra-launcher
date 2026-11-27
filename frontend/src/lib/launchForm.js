import limits from '../../../shared/inputLimits.js';
import fee from '../../../shared/feeRoute.js';
import units from '../../../shared/units.js';

const { parseUnits, formatUnits } = units;

/** The tiers and anti-snipe windows (seconds, 0 = none) Montra enables for one quote. */
export function rowOptions(menu, quote) {
  const want = String(quote).toLowerCase();
  const rows = ((menu && menu.rows) || []).filter((r) => r.enabled && String(r.quote).toLowerCase() === want);
  return {
    tiers: [...new Set(rows.map((r) => r.tierPct))].sort((a, b) => a - b),
    windows: [...new Set(rows.map((r) => (r.window ? r.window.seconds : 0)))].sort((a, b) => a - b),
  };
}

/** "None", "5 s", "5 min": whole minutes read as minutes, everything else as seconds. */
export function windowLabel(seconds) {
  const s = Number(seconds) || 0;
  if (s === 0) return 'None';
  return s % 60 === 0 ? `${s / 60} min` : `${s} s`;
}

/** The shared validators, run as the operator types. A half-built route is a message, never a throw. */
export function formErrors(form) {
  let routeErrors = [];
  try {
    routeErrors = fee.validateFeeRoute(fee.routeFor(form.feeRoute || { kind: 'dev' }));
  } catch (err) {
    routeErrors = [err.message];
  }
  return [...limits.validateLaunchInput(form), ...routeErrors];
}

/** The POST /launch/preflight body. A wallet with no positive amount is not buying. */
export function preflightBody(form, wallets) {
  const { buys = {}, ...rest } = form;
  const buying = [];
  for (const w of wallets) {
    const amount = String(buys[w.id] ?? '').trim();
    if (/^\d+(\.\d+)?$/.test(amount) && Number(amount) > 0) buying.push({ walletId: w.id, amount });
  }
  return { ...rest, buys: buying };
}

/** total / wallets, in the quote's units; the rounding dust goes to the last wallet so the sum is exact. */
export function splitEvenly(total, ids, decimals) {
  if (!ids.length || !String(total).trim()) return {};
  const all = parseUnits(total, decimals);
  const each = all / BigInt(ids.length);
  const out = {};
  ids.forEach((id, i) => {
    const v = i === ids.length - 1 ? all - each * BigInt(ids.length - 1) : each;
    out[id] = formatUnits(v, decimals, decimals);
  });
  return out;
}

/** "1" or "0.5" (percent) -> 100 or 50 basis points; null when it is not a number. */
export function slippageToBps(percent) {
  const s = String(percent).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** The fee route as the PLAN holds it (not as the form was left), for the plan view and the confirm dialog. */
export function routeSummary(plan) {
  const p = (plan && plan.params) || {};
  const recipients = p.feeRecipients || [];
  const shares = p.feeShares || [];
  if (!recipients.length) return 'Dev wallet';
  return recipients
    .map((r, i) => {
      const who = String(r).toLowerCase() === fee.HOLDERS ? 'Holders' : r;
      return `${who} (${(Number(shares[i]) / 100).toString()}%)`;
    })
    .join(', ');
}

const TONE = { mined: 'ok', confirmed: 'ok', sent: 'wait', signed: 'wait', unconfirmed: 'wait', failed: 'bad', reverted: 'bad', refused: 'bad', dropped: 'bad', expired: 'bad' };

/** One buy, approval or sell status as { label, tone } for a status table. */
export function outcome(status, { running = false, dryRun = false } = {}) {
  if (!status) return running ? { label: 'pending', tone: 'wait' } : { label: '—', tone: 'none' };
  if (status === 'unconfirmed') return { label: 'unconfirmed — may still land; press Resume', tone: 'wait' };
  // Past its deadline with no receipt: those bytes can only revert, and Resume re-quotes it.
  if (status === 'expired') return { label: 'expired — can only revert; Resume re-quotes it', tone: 'bad' };
  if (status === 'signed' && dryRun) return { label: 'signed (dry run)', tone: 'wait' };
  return { label: status, tone: TONE[status] || 'none' };
}

/** True while no edit has happened since the request began: a late answer for an old form is dropped. */
export function isCurrentRequest(captured, current) {
  return captured === current;
}
