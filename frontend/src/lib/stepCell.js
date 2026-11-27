// How one step of a fund or sweep job reads in the per-wallet status table.

const TONE = { mined: 'ok', sent: 'wait', signed: 'wait', reverted: 'bad', refused: 'bad', dropped: 'bad', expired: 'bad' };

/**
 * { label, tone } for a step record. With no record, the cell is `pending`
 * while the job runs and the step was planned, `skipped` once it is over (the
 * job never needed it, e.g. an empty wallet), and a dash when never planned.
 */
export function stepCell(step, { planned = true, running = false } = {}) {
  if (!step) {
    if (!planned) return { label: '—', tone: 'none' };
    return running ? { label: 'pending', tone: 'wait' } : { label: 'skipped', tone: 'none' };
  }
  let label = step.status;
  if (step.status === 'signed' && step.dryRun) label = 'signed (dry run)';
  else if (step.status === 'refused' || step.status === 'dropped') {
    const why = step.code || step.note;
    if (why) label = `${step.status}: ${why}`;
  }
  return { label, tone: TONE[step.status] || 'none' };
}

export const fundKeys = (id) => ({ hype: `hype:${id}`, quote: `quote:${id}`, approve: `approveQuote:${id}` });
export const sweepKeys = (id, token, quote) => ({
  token: token ? `token:${token}:${id}` : null,
  quote: quote ? `token:${quote}:${id}` : null,
  hype: `hype:${id}`,
});
