import { useCallback, useEffect, useState } from 'react';
import * as api from '../api.js';
import Section, { Busy } from './Section.jsx';
import Modal, { Fact } from './Modal.jsx';
import { jobActions, ROUTES, visibleJobs, jobIdIn, describeJob, whenOf, statusTone, jobTab } from '../lib/recentJobs.js';

const TYPES = ['fund', 'sweep', 'launch', 'sell'];

/**
 * Every recent job of this user, from the server, so any earlier job can be found and resumed
 * by its id: from another browser, after a newer job of the same kind, or with storage cleared.
 * A refusal that names a job (the pending-send 409, "Job <id> … Resume that job first") marks
 * its row here. Resume and Stop call each kind's own routes; Resume asks first, as the fund and
 * sweep panels do.
 */
export default function RecentJobsPanel({ dryRun, report }) {
  const [jobs, setJobs] = useState([]);
  const [type, setType] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null); // the job to resume
  const [conflict, setConflict] = useState('');
  const [named, setNamed] = useState(null);

  const load = useCallback(async () => {
    try {
      const out = await api.jobs({ type: type || undefined, limit: 50 });
      setJobs(visibleJobs(out.jobs));
      setReadError('');
    } catch (err) {
      setReadError(err.message);
    } finally {
      setLoaded(true);
    }
  }, [type]);

  useEffect(() => {
    load();
  }, [load]);

  // A refusal anywhere on the page that names a job points at its row, and refreshes the list.
  useEffect(() => {
    const onNotice = (e) => {
      const id = e.detail && e.detail.kind === 'error' ? jobIdIn(e.detail.message) : null;
      if (!id) return;
      setNamed(id);
      load();
    };
    window.addEventListener('montra:notice', onNotice);
    return () => window.removeEventListener('montra:notice', onNotice);
  }, [load]);

  // While a listed job runs, keep its status current.
  const anyRunning = jobs.some((j) => j.status === 'running');
  useEffect(() => {
    if (!anyRunning) return undefined;
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [anyRunning, load]);

  async function act(name, fn) {
    setBusy(name);
    setConflict('');
    try {
      await fn();
    } catch (err) {
      // The server's sentence was toasted; a 409 also stays here: it says what to do first.
      if (err.status === 409) setConflict(err.message);
    } finally {
      setBusy('');
      load();
    }
  }

  const resume = (job) =>
    act(`resume:${job.id}`, async () => {
      await api[ROUTES[job.type].resume](job.id);
      report(`${job.type} job ${job.id} resumed`);
    });
  const stop = (job) =>
    act(`stop:${job.id}`, async () => {
      await api[ROUTES[job.type].stop](job.id);
      report(`stop requested for ${job.type} job ${job.id}: it ends after the send in flight`);
    });

  return (
    <Section title="Recent jobs">
      <div className="row">
        <span className="ctl-label">Show</span>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="which kind of job to list">
          <option value="">every kind</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button type="button" className="quiet" onClick={() => load()}>
          Refresh
        </button>
        <span className="hint">newest first; a refusal that names a job marks it here</span>
      </div>

      {readError && <p className="hint">Could not read the jobs: {readError}</p>}

      {conflict && (
        <div className="notice danger" role="alert">
          <h3>The server refused</h3>
          <ul>
            <li>{conflict}</li>
          </ul>
        </div>
      )}

      {loaded && !jobs.length && !readError ? (
        <p className="hint">No jobs yet.</p>
      ) : (
        <div className="table-scroll">
          <table className="wallet-list recent-jobs">
            <thead>
              <tr>
                <th>Job</th>
                <th>Status</th>
                <th>What</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => {
                const can = jobActions(job);
                const tab = jobTab(job);
                return (
                  <tr key={job.id} className={job.id === named ? 'is-named' : undefined} aria-current={job.id === named ? 'true' : undefined}>
                    <td className="job-id">
                      <span className="mono">{job.id}</span>
                      <div className="hint">
                        {job.type}
                        {tab ? ` · ${tab}` : ''} · {whenOf(job.createdAt)}
                      </div>
                    </td>
                    <td className="job-status">
                      <span className={`job-cell ${statusTone(job.status)}`}>{job.status}</span>
                      {job.error ? <div className="hint">{job.error}</div> : null}
                    </td>
                    <td className="job-what">{describeJob(job)}</td>
                    <td className="job-actions">
                      {can.stop && (
                        <Busy busy={busy === `stop:${job.id}`} disabled={Boolean(busy)} onClick={() => stop(job)}>
                          Stop
                        </Busy>
                      )}
                      {can.resume && (
                        <Busy
                          className="spend"
                          busy={busy === `resume:${job.id}`}
                          disabled={Boolean(busy)}
                          onClick={() => setConfirm(job)}
                        >
                          Resume
                        </Busy>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(confirm)}
        title={confirm ? `Resume the ${confirm.type} job?` : ''}
        question={null}
        confirmLabel="Resume"
        onConfirm={() => {
          const job = confirm;
          setConfirm(null);
          if (job) resume(job);
        }}
        onCancel={() => setConfirm(null)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: nothing will be broadcast</h3>
          </div>
        )}
        {confirm && (
          <div className="modal-facts">
            <Fact label="Job" mono>
              {confirm.id}
            </Fact>
            <Fact label="Type">{confirm.type}</Fact>
            {jobTab(confirm) && <Fact label="Wallets">{jobTab(confirm)} tab</Fact>}
            <Fact label="Status">{confirm.status}</Fact>
            <Fact label="What">{describeJob(confirm)}</Fact>
            <Fact label="Created">{whenOf(confirm.createdAt)}</Fact>
          </div>
        )}
        <p>
          Resume first checks what landed. A transaction that may still be on its way is resent as the same signed bytes, never signed twice. A buy or
          sell past its deadline, with no receipt and its nonce still unused, can only revert: it is re-quoted and signed fresh. Steps marked dropped
          are skipped and never sent again.
        </p>
        {!dryRun && <p>Whatever this job still has to send is real.</p>}
      </Modal>
    </Section>
  );
}
