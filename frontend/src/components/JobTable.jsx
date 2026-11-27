import { stepCell } from '../lib/stepCell.js';
import { summarizeJob } from '../lib/jobs.js';
import Address from './Address.jsx';

/**
 * The per-wallet status table of a fund or sweep job: one row per wallet, one
 * cell per step, each showing that step's own status.
 *
 *   rows     [{ id, address, label }]
 *   columns  [{ title, key(row) -> step key | null, planned(row) -> bool }]
 */
export default function JobTable({ job, rows, columns }) {
  if (!job) return null;
  const running = job.status === 'running';
  const sum = summarizeJob(job);
  const dryRun = Boolean(job.data && job.data.dryRun);
  const log = Array.isArray(job.log) ? job.log.slice(-4) : [];

  return (
    <div className="job-table">
      {dryRun && (
        <div className="notice">
          <h3>DRY RUN</h3>
          <ul>
            <li>Nothing was broadcast. Every step stops at signing.</li>
          </ul>
        </div>
      )}
      <p className="hint">
        Job {job.status}: {sum.mined} mined, {sum.signed} signed, {sum.sent} sent, {sum.failed} reverted, {sum.skipped}{' '}
        other, of {sum.total} step{sum.total === 1 ? '' : 's'} so far.
      </p>
      {job.error && (
        <div className="notice danger">
          <h3>The job stopped with an error</h3>
          <ul>
            <li>{job.error}</li>
          </ul>
        </div>
      )}
      <div className="table-scroll">
        <table className="wallet-list">
          <thead>
            <tr>
              <th>Wallet</th>
              {columns.map((c) => (
                <th key={c.title}>{c.title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="addr">
                  <Address value={r.address} />
                </td>
                {columns.map((c) => {
                  const key = c.key(r);
                  const cell = stepCell(key ? job.steps && job.steps[key] : undefined, {
                    planned: key ? c.planned(r) : false,
                    running,
                  });
                  return (
                    <td key={c.title}>
                      <span className={`job-cell ${cell.tone}`}>{cell.label}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {log.length > 0 && (
        <ul className="hint">
          {log.map((l, i) => (
            <li key={i}>{typeof l === 'string' ? l : l.message || JSON.stringify(l)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
