import { useEffect, useRef, useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Modal, { Fact } from './Modal.jsx';
import Address from './Address.jsx';
import JobTable from './JobTable.jsx';
import { usePollJob } from '../lib/usePollJob.js';
import { loadId, saveId } from '../lib/savedJob.js';
import { shortAddress } from '../format.js';
import { scopeOf } from '../lib/scopes.js';

const { isAddress } = units;
const RESUMABLE = new Set(['planned', 'failed', 'stopped', 'needs-reconcile']);

// Every sentence that differs by scope lives here; the JSX only reads it.
const COPY = {
  launch: {
    lede: 'Tokens first, then HYPE down to about zero, back to the dev wallet.',
    empty: 'No bundle wallets to sweep.',
    all: 'select every bundle wallet',
    title: 'Sweep back to the dev wallet?',
    real: 'This moves real funds out of the selected wallets.',
  },
  transfer: {
    lede: 'Any quote token first, then HYPE down to about zero, back to the source wallet.',
    empty: 'No destination wallets to sweep.',
    all: 'select every destination wallet',
    title: 'Sweep back to the source wallet?',
    real: 'This moves real funds out of the selected wallets.',
  },
};
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Sweep the bundle wallets back to the dev wallet: tokens first, then HYPE down
 * to about zero. A server-held job, like the funding run.
 */
export default function SweepPanel({ scope, step, wallets, quote, token, tokenSymbol, dryRun, reload, report, nums = {} }) {
  const sc = scopeOf(scope);
  const copy = COPY[sc.name];
  const hasTokenOption = sc.name !== 'transfer';
  const erc20 = Boolean(quote && !quote.native);
  const [picked, setPicked] = useState(() => new Set());
  const [withToken, setWithToken] = useState(true);
  const [withQuote, setWithQuote] = useState(true);
  const [jobId, setJobIdState] = useState(() => loadId(sc.jobKeys.sweep));
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [conflict, setConflict] = useState('');

  const setJobId = (id) => {
    setJobIdState(id);
    saveId(sc.jobKeys.sweep, id);
  };

  const job = usePollJob(api.sweepJob, jobId, { onGone: () => setJobId(null) });
  const running = Boolean(job && job.status === 'running');
  const canResume = Boolean(job && RESUMABLE.has(job.status));

  useEffect(() => {
    if (job && job.status !== 'running') reload().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job && job.status]);

  // A wallet that has gone must not stay ticked.
  useEffect(() => {
    setPicked((prev) => {
      const live = new Set(wallets.map((w) => w.id));
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [wallets]);

  const chosen = wallets.filter((w) => picked.has(w.id));
  const allPicked = wallets.length > 0 && chosen.length === wallets.length;
  const allBox = useRef(null);
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = chosen.length > 0 && !allPicked;
  }, [chosen.length, allPicked]);

  const tokenOk = hasTokenOption && Boolean(token) && isAddress(token);
  const body = {
    walletIds: chosen.map((w) => w.id),
    ...(tokenOk && withToken ? { token } : {}),
    ...(erc20 && withQuote ? { quote: quote.address } : {}),
    ...(sc.name === 'transfer' ? { scope: sc.name } : {}),
  };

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
      const out = await api.sweep(body);
      setJobId(out.job.id);
      report(dryRun ? 'dry-run sweep job started' : 'sweep job started');
    });

  const resume = () =>
    act('resume', async () => {
      await api.resumeSweep(jobId);
      setJobIdState(null);
      setTimeout(() => setJobIdState(jobId), 0);
      report('sweep job resumed');
    });

  const stop = () =>
    act('stop', async () => {
      await api.stopSweep(jobId);
      report('stop requested: the job ends after the send in flight');
    });

  // The table follows the JOB, not the form: what was swept is what it shows.
  const byId = new Map(wallets.map((w) => [w.id, w]));
  const jobTokens = (job && job.data && job.data.tokens) || [];
  const rows = ((job && job.data && job.data.walletIds) || []).map((id) => ({
    id,
    address: byId.get(id) ? byId.get(id).address : id,
  }));
  const nameOf = (addr) =>
    quote && same(addr, quote.address) ? quote.symbol : token && same(addr, token) ? tokenSymbol || 'Token' : shortAddress(addr);
  const columns = [
    ...jobTokens.map((addr) => ({
      title: nameOf(addr),
      key: (r) => `token:${addr}:${r.id}`,
      planned: () => true,
    })),
    { title: 'HYPE', key: (r) => `hype:${r.id}`, planned: () => true },
  ];

  const blocked = chosen.length === 0 || running;

  return (
    <Step {...step}>
      <p className="lede">{copy.lede}</p>

      {wallets.length === 0 ? (
        <p className="hint">{copy.empty}</p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="wallet-list">
              <thead>
                <tr>
                  <th>
                    <input
                      ref={allBox}
                      type="checkbox"
                      checked={allPicked}
                      title={copy.all}
                      onChange={(e) => setPicked(e.target.checked ? new Set(wallets.map((w) => w.id)) : new Set())}
                    />
                  </th>
                  <th>Wallet</th>
                </tr>
              </thead>
              <tbody>
                {wallets.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={picked.has(w.id)}
                        aria-label={`sweep ${w.address}`}
                        onChange={(e) =>
                          setPicked((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(w.id);
                            else next.delete(w.id);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="addr">
                      <Address value={w.address} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="row">
            <button className="link" onClick={() => setPicked(new Set(wallets.map((w) => w.id)))}>
              all
            </button>
            <button className="link" onClick={() => setPicked(new Set())}>
              none
            </button>
            {hasTokenOption && (
              <label>
                <input
                  type="checkbox"
                  checked={tokenOk && withToken}
                  disabled={!tokenOk}
                  onChange={(e) => setWithToken(e.target.checked)}
                />{' '}
                Include the token{tokenOk ? ` (${tokenSymbol || shortAddress(token)})` : ''}
              </label>
            )}
            {erc20 && (
              <label>
                <input type="checkbox" checked={withQuote} onChange={(e) => setWithQuote(e.target.checked)} /> Include{' '}
                {quote.symbol}
              </label>
            )}
            {hasTokenOption && !tokenOk && (
              <span className="hint">set a token address in step {nums.wallets} on the Launch tab to sweep it too</span>
            )}
          </div>

          {conflict && (
            <div className="notice danger" role="alert">
              <h3>The server refused to start</h3>
              <ul>
                <li>{conflict}</li>
                {canResume && <li>An earlier sweep job can still be resumed below. Do that first.</li>}
              </ul>
            </div>
          )}

          <div className="row">
            <Busy className="spend" busy={busy === 'start'} disabled={blocked} onClick={() => setConfirm('start')}>
              Start
            </Busy>
            <Busy busy={busy === 'stop'} disabled={!running} onClick={stop}>
              Stop
            </Busy>
            <Busy
              className="spend"
              busy={busy === 'resume'}
              disabled={!canResume || Boolean(busy)}
              onClick={() => setConfirm('resume')}
            >
              Resume
            </Busy>
            {chosen.length === 0 && <span className="hint">tick the wallets to sweep</span>}
          </div>

          <JobTable job={job} rows={rows} columns={columns} />
        </>
      )}

      <Modal
        open={Boolean(confirm)}
        title={confirm === 'resume' ? 'Resume the sweep?' : copy.title}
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
            <Fact label="Job">{jobId}</Fact>
          ) : (
            <>
              <Fact label="Wallets">{chosen.length}</Fact>
              <Fact label="Tokens">
                {[body.token ? tokenSymbol || shortAddress(body.token) : null, body.quote ? quote.symbol : null]
                  .filter(Boolean)
                  .join(', ') || 'none'}
              </Fact>
              <Fact label="HYPE">down to about zero</Fact>
            </>
          )}
        </div>
        <p>{copy.lede}</p>
        {!dryRun && <p>{copy.real}</p>}
      </Modal>
    </Step>
  );
}
