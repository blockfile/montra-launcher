import { assertBackupScope, backupFileName, checkBackupScope } from './components/backupScope.js';
import { buildXlsx, XLSX_MIME } from './components/xlsx.js';

// The API key lives in module scope for the life of the tab, mirrored into
// sessionStorage so that a refresh does not cost the operator a re-paste.
//
// sessionStorage, NOT localStorage. localStorage is shared by every tab on the
// origin and survives until something explicitly clears it, so a key written
// there outlives the session that needed it and is readable by anything that
// ever runs on this origin. For a credential that can spend every wallet the
// console holds, that is too long a life and too wide an audience.
// sessionStorage is scoped to this one tab: a refresh keeps the key, closing
// the tab discards it, and a second tab starts blank.
//
// Deployments that inject the key at nginx (see deploy/nginx.conf) never
// call setApiKey at all, so in that arrangement nothing is stored anywhere.
const STORAGE_KEY = 'montra-launcher.apiKey';

// Storage can be disabled outright, and a console that refuses to load because
// of a browser setting is worse than one that asks for the key again.
function readStored() {
  try {
    return sessionStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

let apiKey = readStored();

/** The key this tab is using, if any. Read once at mount to seed the field. */
export function getApiKey() {
  return apiKey;
}

export function setApiKey(key) {
  // Trimmed: a pasted key often carries a space or a line break, and the server compares exactly.
  apiKey = String(key || '').trim();
  try {
    if (apiKey) sessionStorage.setItem(STORAGE_KEY, apiKey);
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Not fatal: the key still works for this page view.
  }
}

/**
 * Raise a visible notice. Every blocked action and every completed one can flag
 * itself here, and a single listener (see Toaster) shows it, so a refusal is
 * never a silent failure into a panel a page away. `kind` is 'error' | 'ok' |
 * 'info'.
 */
export function notify(message, kind = 'info') {
  if (typeof window !== 'undefined' && message) {
    window.dispatchEvent(new CustomEvent('montra:notice', { detail: { message: String(message), kind } }));
  }
}

// What a refusal says. A 422 from preflight carries { plan }, whose errors are
// every reason the launch cannot go ahead; they are joined so one sentence names
// them all. Otherwise it is the server's { error }, or the bare status.
function messageOf(json, res) {
  if (json && json.error) return String(json.error);
  const errors = json && json.plan && Array.isArray(json.plan.errors) ? json.plan.errors : null;
  if (errors && errors.length) return errors.join('; ');
  return `${res.status} ${res.statusText || ''}`.trim();
}

function failure(res, json, { quiet, method }) {
  const message = messageOf(json, res);
  // A blocked mutation always announces itself. Reads fail quietly: their
  // callers already handle it.
  if (method !== 'GET' && !quiet) notify(message, 'error');
  const err = new Error(message);
  // THE STATUS, NOT JUST THE SENTENCE. Absent when fetch itself rejects, and
  // that absence is meaningful: no status means no response at all.
  err.status = res.status;
  if (json && json.plan) err.plan = json.plan;
  return err;
}

/**
 * Every call goes through here: the x-api-key header, a JSON body, and on a
 * non-2xx answer an Error(message) carrying `.status` (and `.plan` on a 422).
 * `quiet: true` suppresses the automatic error toast for THIS call; the caller
 * then owns the notice.
 */
export async function api(path, method = 'GET', body, { quiet = false } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
  if (!res.ok) throw failure(res, json, { quiet, method });
  return json;
}

const qs = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
};
const seg = encodeURIComponent;

// Status. health(): { dryRun, chainId, registry, addresses, rpc: { ok, sends, route, reason } }.
export const health = () => api('/health');
export const menu = () => api('/montra/menu');

// Wallets. Amounts come back as decimal-string wei; null means unread.
// `scope` rides along only for 'transfer', so launch URLs stay exactly what they were.
export const wallets = ({ quote, token, scope } = {}) =>
  api(`/wallets${qs({ quote, token, scope: scope === 'transfer' ? 'transfer' : undefined })}`);
export const generate = (count, label, role) => api('/wallets/generate', 'POST', { count, label, role });
export const importKeys = (keys, label, role) => api('/wallets/import', 'POST', { privateKeys: keys, label, role });
export const removeWallet = (id) => api(`/wallets/${seg(id)}`, 'DELETE');
export const exportKey = (id) => api('/wallets/export', 'POST', { id, confirm: true });
export const backup = (opts = {}) => api('/wallets/backup', 'POST', { confirm: true, ...opts });

// Funding. The job getters answer { job }; usePollJob accepts that or the bare job.
export const fund = (body) => api('/transfer/fund', 'POST', body);
export const fundJob = (id) => api(`/transfer/fund/${seg(id)}`);
export const stopFund = (id) => api(`/transfer/fund/${seg(id)}/stop`, 'POST');
export const resumeFund = (id) => api(`/transfer/fund/${seg(id)}/resume`, 'POST');
export const budget = (scope) => api(`/transfer/budget${qs({ scope: scope === 'transfer' ? 'transfer' : undefined })}`);

// Sweep.
export const sweep = (body) => api('/transfer/sweep', 'POST', body);
export const sweepJob = (id) => api(`/transfer/sweep/${seg(id)}`);
export const stopSweep = (id) => api(`/transfer/sweep/${seg(id)}/stop`, 'POST');
export const resumeSweep = (id) => api(`/transfer/sweep/${seg(id)}/resume`, 'POST');

// Launch.
/**
 * Preflight builds the plan and sends nothing. 200 -> { planId, plan }. A 422
 * throws an Error whose message joins every plan error and whose `.plan` holds
 * the whole plan, so the form can list each one. It never toasts: the form owns
 * the display.
 */
export const preflight = (body) => api('/launch/preflight', 'POST', body, { quiet: true });
export const launch = (planId) => api('/launch', 'POST', { planId, confirm: true });
export const launchJob = (id) => api(`/launch/${seg(id)}`);
export const resumeLaunch = (id) => api(`/launch/${seg(id)}/resume`, 'POST');
export const launches = () => api('/launches');

/**
 * The raw image is the request body, with its own image/* content type; the
 * backend forwards it to Montra's metadata API. Same API key gate as every
 * mutating route. Resolves to { uri, url }.
 */
export async function uploadLogo(file) {
  const res = await fetch('/api/launch/logo', {
    method: 'POST',
    headers: { 'content-type': file.type, 'x-api-key': apiKey },
    body: file,
  });
  const json = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
  if (!res.ok) throw failure(res, json, { quiet: true, method: 'POST' });
  return json;
}

// Sell.
export const sell = (body) => api('/sell', 'POST', body);
export const sellJob = (id) => api(`/sell/${seg(id)}`);
export const stopSell = (id) => api(`/sell/${seg(id)}/stop`, 'POST');
export const resumeSell = (id) => api(`/sell/${seg(id)}/resume`, 'POST');

// Every kind of job, newest first: { jobs }. type: fund | sweep | launch | sell; limit: 1-100.
export const jobs = ({ type, limit } = {}) => api(`/jobs${qs({ type, limit })}`);

/**
 * Download one scope's private keys as a file: the dev and bundle wallets
 * (scope 'launch') or the source and destination wallets (scope 'transfer').
 *
 *   scope      REQUIRED: 'launch' or 'transfer'. Never defaulted.
 *   role       one tier only: 'dev' or 'bundle' on launch, 'source' or 'dest' on transfer.
 *   walletIds  exactly these wallets (the table's ticked rows). Wins over role;
 *              an empty list is treated as no selection, so a mis-wired caller
 *              cannot silently widen the file.
 *   format     'json', 'csv' or 'xlsx' (address and key, every cell text so no
 *              key is ever read as a number).
 *
 * The keys go straight from the response into a Blob and never touch the DOM:
 * anything rendered on screen can be screenshotted, shoulder-surfed, or left
 * open in a tab.
 */
export async function downloadBackup({ scope, role = null, walletIds = null, format = 'json' } = {}) {
  // Required, never defaulted: this path hands over private keys.
  if (scope !== 'launch' && scope !== 'transfer') throw new Error('downloadBackup needs a scope');
  assertBackupScope(scope);
  const ids = Array.isArray(walletIds) && walletIds.length ? walletIds : null;
  const payload = { scope };
  if (ids) payload.walletIds = ids;
  else if (role) payload.role = role;

  const data = await backup(payload);
  checkBackupScope(data, scope);

  const body =
    format === 'xlsx'
      ? buildXlsx(
          [['Public address', 'Private key'], ...data.wallets.map((w) => [w.address, w.privateKey])],
          { sheetName: 'Wallets', colWidths: [46, 70] }
        )
      : format === 'csv'
        ? ['role,label,address,privateKey']
            .concat(data.wallets.map((w) => [w.role, w.label, w.address, w.privateKey].join(',')))
            .join('\n')
        : JSON.stringify(data, null, 2);
  const type = format === 'xlsx' ? XLSX_MIME : 'text/plain';

  // The scope rides in the FILENAME, not only inside the file. The count and the
  // tier are read from the wallets the backend RETURNED, not from what was asked
  // for, so the name cannot claim a file holds something it does not.
  const name = backupFileName({
    wallets: data.wallets,
    qualifier: ids ? 'selected' : '',
    ext: format,
    date: new Date(data.exportedAt),
    scope,
  });
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);

  return `${data.count} key(s) written to ${name} — store it offline`;
}
