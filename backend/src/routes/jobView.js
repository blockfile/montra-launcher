'use strict';

// Signed transactions never leave the server: strip every step's raw.
function publicJob(job) {
  if (!job) return job;
  const steps = {};
  for (const [k, s] of Object.entries(job.steps || {})) { const { raw, ...rest } = s; steps[k] = rest; } // eslint-disable-line no-unused-vars
  return { ...job, steps };
}

// A job planned or run in one mode never resumes in the other. A dry-run job
// resumed live would act on a plan that was only ever a preview. Use it in
// EVERY resume route (fund, sweep, launch, sell) and when starting a job.
function assertSameMode(ctx, job) {
  const was = Boolean(job.data && job.data.dryRun);
  const now = Boolean(ctx.config.dryRun);
  if (was !== now) {
    throw Object.assign(new Error(`This job was created with DRY_RUN=${was}; the server now runs DRY_RUN=${now}. Start a new one.`), { status: 409 });
  }
}

module.exports = { publicJob, assertSameMode };
