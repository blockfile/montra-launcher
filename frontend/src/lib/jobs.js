// Pure helpers over the job records the backend returns (publicJob: no raw).

export const isFinal = (status) => status === 'done' || status === 'failed' || status === 'stopped';

// The server has no such job (a fresh data/ folder, another server): every poll would
// answer 404 again, so the saved id is dead. No status means no response at all, a blip.
export const isGone = (err) => Boolean(err && err.status === 404);

export function summarizeJob(job) {
  const out = { total: 0, mined: 0, signed: 0, sent: 0, failed: 0, skipped: 0, status: job.status, dryRun: Boolean(job.data && job.data.dryRun) };
  for (const s of Object.values(job.steps || {})) {
    out.total += 1;
    if (s.status === 'mined') out.mined += 1;
    else if (s.status === 'signed') out.signed += 1;
    else if (s.status === 'sent') out.sent += 1;
    else if (s.status === 'reverted') out.failed += 1;
    else out.skipped += 1;
  }
  return out;
}
