import { useEffect, useRef, useState } from 'react';
import * as api from '../api.js';
import Step from '../components/Step.jsx';
import { Busy } from '../components/Section.jsx';
import Modal, { Fact } from '../components/Modal.jsx';
import Address from '../components/Address.jsx';
import JobTable from '../components/JobTable.jsx';
import { usePollJob } from '../lib/usePollJob.js';
import { loadId, saveId } from '../lib/savedJob.js';
import { showUnits } from '../lib/amounts.js';
import * as season from './api.js';
import { plural } from './time.js';

const JOB_KEY = 'montra-launcher.season.sweepJob';
const RESUMABLE = new Set(['planned', 'failed', 'stopped', 'needs-reconcile']);
const unread = (w) => w.hype === null || w.hype === undefined;

/**
 * Step 5: sweep the funding wallets to a super-main.
 *
 * What is left in the ordinary funding wallets goes to one super-main, through Relay or
 * directly. It is a server-held job like every other sweep in this console, so it can be
 * stopped and resumed and it shows in Recent jobs.
 *
 * SEED WALLETS ARE NEVER SWEPT. The server takes funding wallets only and refuses a
 * request that names anything else; a funding wallet a live campaign still needs is
 * skipped, at the preview and again right before its send.
 */
export default function SweepFundersPanel({ step, funders, dryRun, explorer, reload, report }) {
  const [dest, setDest] = useState('');
  const [route, setRoute] = useState('relay');
  const [preview, setPreview] = useState(null);
  const [ticked, setTicked] = useState([]);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null); // 'start' | 'resume'
  const [conflict, setConflict] = useState('');
  const [jobId, setJobIdState] = useState(() => loadId(JOB_KEY));
  // A preview that answers after the destination or route changed belongs to the old choice.
  const previewSeq = useRef(0);

  const setJobId = (id) => {
    setJobIdState(id);
    saveId(JOB_KEY, id);
  };
  const job = usePollJob(api.sweepJob, jobId, { onGone: () => setJobId(null) });
  const running = Boolean(job && job.status === 'running');
  const canResume = Boolean(job && RESUMABLE.has(job.status));

  // The balances moved once the job stopped moving them.
  useEffect(() => {
    if (job && job.status !== 'running') reload().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job && job.status]);

  const superMains = funders.filter((w) => w.isSuperMain);
  const destOk = superMains.some((w) => w.id === dest);
  const rows = preview ? preview.wallets : [];
  const tickedRows = rows.filter((w) => ticked.includes(w.walletId));
  const tickedWei = tickedRows.reduce((sum, w) => sum + BigInt(w.hype || 0), 0n);
  const allTicked = rows.length > 0 && tickedRows.length === rows.length;
  const direct = (preview ? preview.route : route) === 'direct';
  const link = (address) => (explorer ? `${explorer}/address/${address}` : '');

  const allBox = useRef(null);
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = tickedRows.length > 0 && !allTicked;
  }, [tickedRows.length, allTicked]);

  const reset = () => {
    previewSeq.current += 1;
    setPreview(null);
    setTicked([]);
    setConflict('');
  };

  async function runPreview() {
    setBusy('preview');
    setConflict('');
    previewSeq.current += 1;
    const mine = previewSeq.current;
    try {
      const out = await season.sweepPreview(dest, route);
      if (mine !== previewSeq.current) return;
      setPreview(out);
      setTicked(out.wallets.map((w) => w.walletId));
    } catch (err) {
      // A read fails quietly in the api client; this one is the operator's own press.
      if (mine === previewSeq.current) api.notify(err.message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function act(name, fn) {
    setBusy(name);
    setConflict('');
    try {
      await fn();
    } catch (err) {
      if (err.status === 409) setConflict(err.message);
    } finally {
      setBusy('');
    }
  }

  const start = () =>
    act('start', async () => {
      const out = await season.sweep({ destinationId: preview.destination.walletId, route: preview.route, walletIds: tickedRows.map((w) => w.walletId) });
      setJobId(out.job.id);
      reset();
      report(dryRun ? 'dry-run funder sweep started' : 'funder sweep started');
    });

  const resume = () =>
    act('resume', async () => {
      await season.resumeSweep(jobId);
      // Re-arm the poll: it stopped when the job reached a final state.
      setJobIdState(null);
      setTimeout(() => setJobIdState(jobId), 0);
      report('funder sweep resumed');
    });

  const stop = () =>
    act('stop', async () => {
      await api.stopSweep(jobId);
      report('stop requested: the job ends after the send in flight');
    });

  // The table follows the JOB, not the form: what was swept is what it shows.
  const byId = new Map(funders.map((w) => [w.id, w]));
  const jobRows = ((job && job.data && job.data.walletIds) || []).map((id) => ({ id, address: byId.get(id) ? byId.get(id).address : id }));
  const columns = [{ title: 'HYPE', key: (r) => `hype:${r.id}`, planned: () => true }];
  const jobDest = job && job.data && job.data.sourceAddress;

  return (
    <Step {...step}>
      <p className="lede">
        Sends what is left in the ordinary funding wallets to one super-main. <b>Seed wallets are never swept</b>, other
        super-mains are not touched, and a funding wallet a live campaign still needs is left alone.
      </p>

      {superMains.length === 0 ? (
        <p className="hint">No super-main yet. Flag one in step 1 ("make super-main" on a funding wallet); the sweep ends there.</p>
      ) : (
        <>
          <div className="row">
            <span className="ctl-label">To</span>
            <select
              value={destOk ? dest : ''}
              disabled={Boolean(busy) || running}
              aria-label="destination super-main"
              onChange={(e) => {
                setDest(e.target.value);
                reset();
              }}
            >
              <option value="">choose the super-main</option>
              {superMains.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.address} · {unread(w) ? 'balance not read' : `${showUnits(w.hype, 18, 4)} HYPE`}
                </option>
              ))}
            </select>
          </div>

          <div className="row">
            <span className="ctl-label">Route</span>
            <label>
              <input
                type="radio"
                name="season-sweep-route"
                checked={route === 'relay'}
                disabled={Boolean(busy) || running}
                onChange={() => {
                  setRoute('relay');
                  reset();
                }}
              />{' '}
              Through Relay
            </label>
            <label>
              <input
                type="radio"
                name="season-sweep-route"
                checked={route === 'direct'}
                disabled={Boolean(busy) || running}
                onChange={() => {
                  setRoute('direct');
                  reset();
                }}
              />{' '}
              Direct
            </label>
            <span className="hint">
              {route === 'relay'
                ? 'Each funding wallet pays Relay and a Relay solver pays the super-main, so on chain they are not linked. Relay keeps its fee, and a wallet holding too little for Relay is skipped. Relay itself still lists who paid whom.'
                : 'Each funding wallet pays the super-main itself: gas only, and visible on chain. Every funding wallet swept this way is publicly tied to the super-main.'}
            </span>
          </div>

          <div className="row">
            <Busy className="btn-primary" busy={busy === 'preview'} disabled={!destOk || Boolean(busy) || running} onClick={runPreview}>
              Preview
            </Busy>
            <Busy busy={busy === 'start'} disabled={tickedRows.length === 0 || Boolean(busy) || running} onClick={() => setConfirm('start')}>
              Sweep {plural(tickedRows.length, 'funding wallet')}
            </Busy>
            <Busy className="ghost" busy={busy === 'stop'} disabled={!running} onClick={stop}>
              Stop
            </Busy>
            <Busy className="ghost" busy={busy === 'resume'} disabled={!canResume || Boolean(busy)} onClick={() => setConfirm('resume')}>
              Resume
            </Busy>
            {!preview && <span className="hint">{destOk ? 'preview to see which funding wallets can be swept' : 'choose the super-main first'}</span>}
          </div>

          {conflict && (
            <div className="notice danger" role="alert">
              <h3>The server refused</h3>
              <ul>
                <li>{conflict}</li>
                {canResume && <li>An earlier funder sweep can still be resumed. Do that first, or preview again.</li>}
              </ul>
            </div>
          )}

          {preview && (
            <>
              {rows.length > 0 ? (
                <div className="table-scroll scroll-y" style={{ maxHeight: 340, overflowY: 'auto' }}>
                  <table className="wallet-list">
                    <thead>
                      <tr>
                        <th>
                          <input
                            ref={allBox}
                            type="checkbox"
                            checked={allTicked}
                            title="select every funding wallet in the preview"
                            onChange={() => setTicked(allTicked ? [] : rows.map((w) => w.walletId))}
                          />
                        </th>
                        <th>Funding wallet</th>
                        <th>HYPE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((w) => (
                        <tr key={w.walletId}>
                          <td>
                            <input
                              type="checkbox"
                              checked={ticked.includes(w.walletId)}
                              aria-label={`sweep ${w.address}`}
                              onChange={() => setTicked((p) => (p.includes(w.walletId) ? p.filter((x) => x !== w.walletId) : [...p, w.walletId]))}
                            />
                          </td>
                          <td className="addr">
                            <Address value={w.address} plain href={link(w.address)} />
                          </td>
                          <td>
                            <span className="bal">{showUnits(w.hype)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="hint">No funding wallet has anything to sweep{preview.route === 'relay' ? ' through Relay' : ''}. The table below says why.</p>
              )}
              <p className="hint">
                {tickedRows.length} of {rows.length} ticked, holding <b>{showUnits(tickedWei.toString())} HYPE</b>, to {preview.destination.address}{' '}
                {preview.route === 'direct' ? 'directly' : 'through Relay'}. Each wallet is emptied down to about zero; gas
                {preview.route === 'relay' ? " and Relay's fee come" : ' comes'} out of what arrives.
              </p>

              {preview.skipped.length > 0 && (
                <>
                  <div className="seed-group-head">
                    <b>Skipped</b>
                    <span className="hint">{plural(preview.skipped.length, 'funding wallet')} · not part of this sweep</span>
                  </div>
                  <div className="table-scroll scroll-y" style={{ maxHeight: 240, overflowY: 'auto' }}>
                    <table className="wallet-list">
                      <thead>
                        <tr>
                          <th>Funding wallet</th>
                          <th>HYPE</th>
                          <th>Why</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.skipped.map((s) => (
                          <tr key={s.walletId}>
                            <td className="addr">
                              <Address value={s.address} plain href={link(s.address)} />
                            </td>
                            <td>
                              <span className={`bal ${BigInt(s.hype || 0) > 0n ? '' : 'zero'}`}>{showUnits(s.hype)}</span>
                            </td>
                            <td>
                              <span className="hint">{s.reason}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}

      {job && (
        <>
          <p className="hint">
            Funder sweep job {job.id}
            {jobDest ? ` to ${jobDest}` : ''}
            {job.data && job.data.relay ? ', through Relay' : ', direct'}.
          </p>
          <JobTable job={job} rows={jobRows} columns={columns} />
        </>
      )}

      <Modal
        open={Boolean(confirm) && (confirm === 'resume' || Boolean(preview))}
        title={confirm === 'resume' ? 'Resume the funder sweep?' : `Sweep ${plural(tickedRows.length, 'funding wallet')} to the super-main?`}
        question={null}
        confirmLabel={confirm === 'resume' ? 'Resume sweep' : dryRun ? 'Sweep (dry run)' : 'Sweep'}
        onConfirm={() => {
          const which = confirm;
          setConfirm(null);
          if (which === 'resume') resume();
          else start();
        }}
        onCancel={() => setConfirm(null)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: nothing will be broadcast</h3>
          </div>
        )}
        <div className="modal-facts">
          {confirm === 'resume' ? (
            <>
              <Fact label="Job">{jobId}</Fact>
              {jobDest && (
                <Fact label="To" mono>
                  {jobDest}
                </Fact>
              )}
            </>
          ) : (
            preview && (
              <>
                <Fact label="Funding wallets">{tickedRows.length}</Fact>
                <Fact label="Holding">{showUnits(tickedWei.toString())} HYPE</Fact>
                <Fact label="To" mono>
                  {preview.destination.address}
                </Fact>
                <Fact label="Route">{direct ? 'Direct: each funding wallet is linked to the super-main on chain' : 'Through Relay: no on-chain link to the super-main'}</Fact>
              </>
            )
          )}
        </div>
        <p>Seed wallets are never part of a sweep. A funding wallet that became busy since the preview is skipped by the job.</p>
        {!dryRun && <p>This moves real funds out of the ticked funding wallets.</p>}
      </Modal>
    </Step>
  );
}
