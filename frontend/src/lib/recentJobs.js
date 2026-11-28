// Pure helpers for the Recent jobs panel: which existing route a job's Resume and Stop call,
// which jobs are listed, and the job id a refusal names (the pending-send 409 says
// "Job <id> has a … Resume that job first.").

const RESUMABLE_MONEY = new Set(['planned', 'failed', 'stopped', 'needs-reconcile']);
// As each kind's own panel and route allow it. The launch route resumes only these three.
const RESUMABLE = {
  fund: RESUMABLE_MONEY,
  sweep: RESUMABLE_MONEY,
  sell: RESUMABLE_MONEY,
  launch: new Set(['failed', 'stopped', 'needs-reconcile']),
};

/** The api.js function behind each button. A launch has no stop route. */
export const ROUTES = {
  fund: { resume: 'resumeFund', stop: 'stopFund' },
  sweep: { resume: 'resumeSweep', stop: 'stopSweep' },
  sell: { resume: 'resumeSell', stop: 'stopSell' },
  launch: { resume: 'resumeLaunch', stop: null },
};

/** { resume, stop }: which buttons a job gets. */
export function jobActions(job) {
  const type = job && job.type;
  const status = job && job.status;
  const route = ROUTES[type];
  return {
    resume: Boolean(route && RESUMABLE[type].has(status)),
    stop: Boolean(route && route.stop && status === 'running'),
  };
}

/** Preflight makes a planned launch job every time; one never started is not listed. */
export function visibleJobs(jobs, limit = 20) {
  return (Array.isArray(jobs) ? jobs : []).filter((j) => j && !(j.type === 'launch' && j.status === 'planned')).slice(0, limit);
}

/** The job id (16 hex characters, as the job store makes them) a refusal names, or null. */
export function jobIdIn(message) {
  const m = /\bjob \(?([0-9a-f]{16})\b/i.exec(String(message || ''));
  return m ? m[1] : null;
}

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const len = (v) => (Array.isArray(v) ? v.length : 0);

/** What the job does, in a few words. */
export function describeJob(job) {
  if (!job) return '';
  const d = job.data || {};
  let what;
  if (job.type === 'fund') what = count(len(d.targets), 'wallet');
  else if (job.type === 'sweep') what = count(len(d.walletIds), 'wallet');
  else if (job.type === 'sell') what = `${d.pct}% from ${count(len(d.walletIds), 'wallet')}`;
  else if (job.type === 'launch') {
    const p = (d.plan && d.plan.params) || {};
    const name = p.symbol || p.name;
    what = name ? `${name}, ${count(len(d.plan.buys), 'wallet buy')}` : 'launch';
  } else what = String(job.type || '');
  return d.dryRun ? `${what} · dry run` : what;
}

/**
 * Whose wallets a fund or sweep job moves: 'Launch' (the dev and bundle wallets) or 'Transfer'
 * (the source and destinations), as the server reads the job's scope (none = launch). null for
 * any other kind, and for a scope the server does not know (it refuses to resume that job).
 */
export function jobTab(job) {
  if (!job || (job.type !== 'fund' && job.type !== 'sweep')) return null;
  const scope = job.data && job.data.scope;
  if (scope === undefined || scope === null || scope === '' || scope === 'launch') return 'Launch';
  return scope === 'transfer' ? 'Transfer' : null;
}

const TONES = { done: 'ok', running: 'wait', 'needs-reconcile': 'wait', failed: 'bad' };

/** A job status as a console tone (ok, wait, bad, none). */
export const statusTone = (status) => TONES[status] || 'none';

/** A time in ms as "YYYY-MM-DD HH:MM:SS UTC". */
export function whenOf(ms) {
  if (!Number.isFinite(ms)) return '—';
  return `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}
