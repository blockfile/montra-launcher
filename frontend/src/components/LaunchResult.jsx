import { useEffect, useState } from 'react';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Address from './Address.jsx';
import { usePollJob } from '../lib/usePollJob.js';
import { outcome } from '../lib/launchForm.js';
import { showUnits } from '../lib/amounts.js';

const RESUMABLE = new Set(['failed', 'stopped', 'needs-reconcile']);
export const DRY_RUN_BANNER = 'DRY RUN: the launch was signed, not sent; wallet buys run only after a real launch';

const pct = (n) => (n === null || n === undefined ? '—' : `${n}%`);

/**
 * The live launch: what has landed, the anti-snipe countdown, each wallet's buy
 * and approval, and the team's final share. It polls the job and only reads it,
 * except for Resume, which reconciles on the server and never signs a second launch.
 */
export default function LaunchResult({ step, jobId, onToken, onGone, report }) {
  const [watch, setWatch] = useState(jobId);
  const [busy, setBusy] = useState('');
  const [conflict, setConflict] = useState('');
  // The parent's id wins when it changes (a new launch), without an effect.
  const [seen, setSeen] = useState(jobId);
  if (seen !== jobId) {
    setSeen(jobId);
    setWatch(jobId);
  }
  // The server has no such launch job: stop watching it, and let the page forget the saved id.
  const job = usePollJob(api.launchJob, watch, {
    onGone: () => {
      setWatch(null);
      if (onGone) onGone();
    },
  });

  const data = (job && job.data) || {};
  const result = data.result || null;
  const plan = data.plan || null;
  const steps = (job && job.steps) || {};
  const dryRun = Boolean(data.dryRun);
  const running = Boolean(job && job.status === 'running');
  const launch = result && result.launch;
  const launchStep = steps.launch;
  const token = (launch && launch.token) || (result && result.token) || null;
  // The sell panel starts from the token that was just launched.
  useEffect(() => {
    if (token && onToken) onToken(token);
  }, [token, onToken]);
  const canResume = Boolean(job && RESUMABLE.has(job.status));
  const remaining = Number(data.windowRemaining);

  const resultBuys = (result && result.buys) || [];
  const rows = (plan && plan.buys) || [];
  // Plan rows come first (so a wallet that has not started still shows); a result
  // row with no plan row (it should not happen) is appended rather than dropped.
  const walletIds = [...rows.map((b) => b.walletId), ...resultBuys.map((b) => b.walletId).filter((id) => !rows.some((r) => r.walletId === id))];
  const addressOf = (id) => {
    const r = rows.find((b) => b.walletId === id) || resultBuys.find((b) => b.walletId === id);
    return r && r.address;
  };

  async function resume() {
    setBusy('resume');
    setConflict('');
    try {
      await api.resumeLaunch(watch);
      // The poll restarts only when the id changes, so nudge it.
      const id = watch;
      setWatch(null);
      setTimeout(() => setWatch(id), 0);
      report('launch resumed');
    } catch (err) {
      if (err.status === 409) setConflict(err.message);
    } finally {
      setBusy('');
    }
  }

  const log = job && Array.isArray(job.log) ? job.log.slice(-5) : [];

  return (
    <Step {...step}>
      {!job ? (
        <p className="hint">{watch ? 'reading the launch…' : 'No launch yet. Run Preflight, arm, and press LAUNCH + BUY above.'}</p>
      ) : (
        <>
          {dryRun && (
            <div className="notice">
              <h3>{DRY_RUN_BANNER}</h3>
            </div>
          )}
          <p className="hint">Launch {job.status}</p>
          {job.error && (
            <div className="notice danger" role="alert">
              <h3>The launch stopped with an error</h3>
              <ul>
                <li>{job.error}</li>
              </ul>
            </div>
          )}
          {conflict && (
            <div className="notice danger" role="alert">
              <h3>The server refused to resume</h3>
              <ul>
                <li>{conflict}</li>
              </ul>
            </div>
          )}

          <div className="modal-facts">
            <div className="modal-fact">
              <span>Launch</span>
              <b>
                <span className={`job-cell ${outcome(launchStep && launchStep.status, { running, dryRun }).tone}`}>
                  {outcome(launchStep && launchStep.status, { running, dryRun }).label}
                </span>
                {launchStep && launchStep.hash ? <span className="mono"> {launchStep.hash}</span> : null}
              </b>
            </div>
            <div className="modal-fact">
              <span>Token</span>
              <b className="addr">
                {token ? <Address value={token} full /> : plan && plan.predicted ? `predicted ${plan.predicted.token}` : '—'}
              </b>
            </div>
            {launch && launch.block !== undefined && (
              <div className="modal-fact">
                <span>Block</span>
                <b>{launch.block}</b>
              </div>
            )}
            {steps.approveFactory && (
              <div className="modal-fact">
                <span>Factory approval</span>
                <b>{outcome(steps.approveFactory.status, { dryRun }).label}</b>
              </div>
            )}
            {Number.isFinite(remaining) && remaining > 0 && (
              <div className="modal-fact">
                <span>Anti-snipe window</span>
                <b>{remaining} s left: the wallet buys wait for it to end</b>
              </div>
            )}
          </div>

          {walletIds.length > 0 && (
            <div className="table-scroll">
              <table className="wallet-list">
                <thead>
                  <tr>
                    <th>Wallet</th>
                    <th>Buy</th>
                    <th>Approval</th>
                    <th>Tokens</th>
                    <th>Of supply</th>
                  </tr>
                </thead>
                <tbody>
                  {walletIds.map((id) => {
                    const rb = resultBuys.find((b) => b.walletId === id);
                    const buy = outcome((rb && rb.status) || (steps[`buy:${id}`] && steps[`buy:${id}`].status), { running, dryRun });
                    const apr = outcome(steps[`approve:${id}`] && steps[`approve:${id}`].status, { dryRun });
                    return (
                      <tr key={id}>
                        <td className="addr">
                          <Address value={addressOf(id)} />
                        </td>
                        <td>
                          <span className={`job-cell ${buy.tone}`}>{buy.label}</span>
                          {rb && rb.error ? <div className="hint">{rb.error}</div> : null}
                        </td>
                        <td>
                          <span className={`job-cell ${apr.tone}`}>{apr.label}</span>
                        </td>
                        <td>
                          <span className="bal">
                            {rb && rb.tokens !== null && rb.tokens !== undefined ? showUnits(rb.tokens, 18) : '—'}
                          </span>
                        </td>
                        <td>
                          <span className="bal">{rb ? pct(rb.pctOfSupply) : '—'}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <p className="job-total">
            Team share of supply:{' '}
            {result && result.teamPct !== null && result.teamPct !== undefined ? (
              <b className="tally">{pct(result.teamPct)}</b>
            ) : (
              <span>computed after the launch</span>
            )}
          </p>

          {canResume && (
            <div className="row">
              <Busy className="spend" busy={busy === 'resume'} onClick={resume}>
                Resume
              </Busy>
              <span className="hint">
                Resume first checks what landed. A transaction that may still be on its way is resent as the same signed bytes, and a second
                launch is never signed. A buy past its deadline, with no receipt and its nonce still unused, can only revert: it is re-quoted
                and signed fresh. Steps marked dropped are skipped and never sent again.
              </span>
            </div>
          )}

          {log.length > 0 && (
            <ul className="hint">
              {log.map((l, i) => (
                <li key={i}>{typeof l === 'string' ? l : l.message || JSON.stringify(l)}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </Step>
  );
}
