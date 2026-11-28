import { useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Modal, { Fact } from './Modal.jsx';
import Address from './Address.jsx';
import { usePollJob } from '../lib/usePollJob.js';
import { loadId, saveId } from '../lib/savedJob.js';
import { outcome, slippageToBps } from '../lib/launchForm.js';
import { isPositive, showUnits } from '../lib/amounts.js';

const { isAddress } = units;
const JOB_KEY = 'montra-launcher.sellJob';
const RESUMABLE = new Set(['planned', 'failed', 'stopped', 'needs-reconcile']);

/**
 * Sell a launched token from the operator's wallets, the dev wallet included.
 * The token starts as the last launch. The sells are a server-held job: one
 * per wallet, with an approval first where one is missing; Stop ends it after the
 * send in flight, and Resume retries only what did not land.
 */
export default function SellPanel({ step, token, setToken, wallets, quote, dryRun, reload, report }) {
  // null means "every wallet that holds the token"; once the operator ticks one it is explicit.
  const [picked, setPicked] = useState(null);
  const [pct, setPct] = useState(100);
  const [recipient, setRecipient] = useState('dev');
  const [slippagePct, setSlippagePct] = useState('1');
  const [jobId, setJobIdState] = useState(() => loadId(JOB_KEY));
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [conflict, setConflict] = useState('');
  const setJobId = (id) => {
    setJobIdState(id);
    saveId(JOB_KEY, id);
  };
  const job = usePollJob(api.sellJob, jobId, { onGone: () => setJobId(null) });

  const valid = isAddress(token);
  const holding = (w) => valid && isPositive(w.token);
  const chosen = new Set(picked || wallets.filter(holding).map((w) => w.id));
  const toggle = (id) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked([...next]);
  };
  const slippageBps = slippageToBps(slippagePct);
  const slippageOk = slippageBps !== null && slippageBps <= 5000;
  const running = Boolean(job && job.status === 'running');
  const canResume = Boolean(job && RESUMABLE.has(job.status));
  const blocked = !valid || chosen.size === 0 || !slippageOk || running;

  async function act(name, fn) {
    setBusy(name);
    setConflict('');
    try {
      await fn();
    } catch (err) {
      // A 409 stays on the panel: it says what to do first.
      if (err.status === 409) setConflict(err.message);
    } finally {
      setBusy('');
    }
  }

  const start = () =>
    act('start', async () => {
      const out = await api.sell({ token, walletIds: [...chosen], pct, recipient, slippageBps });
      setJobId(out.job.id);
      report(dryRun ? 'dry-run sell started' : 'sell started');
    });
  const resume = () =>
    act('resume', async () => {
      await api.resumeSell(jobId);
      setJobIdState(null);
      setTimeout(() => setJobIdState(jobId), 0);
      report('sell resumed');
    });
  const stop = () =>
    act('stop', async () => {
      await api.stopSell(jobId);
      report('stop requested: the sell ends after the send in flight');
    });

  // A finished sell changes the balances the list is drawn from.
  const [lastFinal, setLastFinal] = useState('');
  const finalKey = job && job.status !== 'running' ? `${job.id}:${job.status}` : '';
  if (finalKey && finalKey !== lastFinal) {
    setLastFinal(finalKey);
    Promise.resolve(reload && reload()).catch(() => {});
  }

  const jobData = (job && job.data) || {};
  const results = Array.isArray(jobData.result) ? jobData.result : [];
  const jobWallets = Array.isArray(jobData.walletIds) ? jobData.walletIds : [];
  const addressOf = (id) => (wallets.find((w) => w.id === id) || {}).address;
  const steps = (job && job.steps) || {};

  return (
    <Step {...step}>
      <p className="lede">
        Sell what the wallets hold of a launched token. Pick the wallets and how much; the sells run as a job you can
        stop and resume.
      </p>

      <div className="row">
        <label>
          Token
          <input
            placeholder="0x… (the last launch fills this in)"
            value={token}
            onChange={(e) => {
              setToken(e.target.value.trim());
              setPicked(null);
            }}
          />
        </label>
        {token && !valid && <span className="job-total short">not an address</span>}
      </div>

      <div className="table-scroll">
        <table className="wallet-list sell-list">
          <thead>
            <tr>
              <th />
              <th>Wallet</th>
              <th>Holds token</th>
            </tr>
          </thead>
          <tbody>
            {wallets.map((w) => (
              <tr key={w.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`sell from ${w.address}`}
                    checked={chosen.has(w.id)}
                    onChange={() => toggle(w.id)}
                  />
                </td>
                <td className="addr">
                  <Address value={w.address} /> {w.role === 'dev' ? <span className="hint">dev</span> : null}
                </td>
                <td>
                  <span className="bal">{valid ? showUnits(w.token, 18) : '—'}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="row">
        <span className="ctl-label">Amount</span>
        <input
          type="range"
          min="1"
          max="100"
          value={pct}
          aria-label="percent of each wallet's tokens to sell"
          onChange={(e) => setPct(Number(e.target.value))}
        />
        <b className="mono pct-readout">{pct}%</b>
        {[25, 50, 100].map((p) => (
          <button key={p} type="button" className={pct === p ? 'quiet is-on' : 'quiet'} onClick={() => setPct(p)}>
            {p}%
          </button>
        ))}
      </div>

      <div className="row">
        <span className="ctl-label">Proceeds to</span>
        <label>
          <input type="radio" name="sell-recipient" checked={recipient === 'dev'} onChange={() => setRecipient('dev')} />{' '}
          Dev wallet
        </label>
        <label>
          <input type="radio" name="sell-recipient" checked={recipient === 'self'} onChange={() => setRecipient('self')} />{' '}
          Each wallet
        </label>
        <label>
          Slippage (%)
          <input
            className="fund-input"
            inputMode="decimal"
            value={slippagePct}
            onChange={(e) => setSlippagePct(e.target.value)}
          />
        </label>
        {!slippageOk && <span className="job-total short">0 to 50</span>}
      </div>

      {conflict && (
        <div className="notice danger" role="alert">
          <h3>The server refused</h3>
          <ul>
            <li>{conflict}</li>
            {canResume && <li>An earlier sell can still be resumed below. Do that first.</li>}
          </ul>
        </div>
      )}

      <div className="row">
        <Busy className="spend" busy={busy === 'start'} disabled={blocked} onClick={() => setConfirm(true)}>
          Start
        </Busy>
        <Busy busy={busy === 'stop'} disabled={!running} onClick={stop}>
          Stop
        </Busy>
        <Busy className="spend" busy={busy === 'resume'} disabled={!canResume || Boolean(busy)} onClick={resume}>
          Resume
        </Busy>
        {!valid && <span className="hint">enter the token address</span>}
        {valid && chosen.size === 0 && <span className="hint">tick at least one wallet</span>}
      </div>

      {job && (
        <div className="job-table">
          {Boolean(jobData.dryRun) && (
            <div className="notice">
              <h3>DRY RUN</h3>
              <ul>
                <li>Nothing was broadcast. Every step stops at signing.</li>
              </ul>
            </div>
          )}
          <p className="hint">Sell {job.status}</p>
          {job.error && (
            <div className="notice danger">
              <h3>The sell stopped with an error</h3>
              <ul>
                <li>{job.error}</li>
              </ul>
            </div>
          )}
          <div className="table-scroll">
            <table className="wallet-list sell-results">
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th>Status</th>
                  <th>Sold</th>
                  <th>Received ({quote.symbol})</th>
                </tr>
              </thead>
              <tbody>
                {jobWallets.map((id) => {
                  const r = results.find((x) => x.walletId === id);
                  const s = steps[`sell:${id}`];
                  const o = outcome((r && r.status) || (s && s.status), { running, dryRun: Boolean(jobData.dryRun) });
                  const amountIn = (r && r.amountIn) || (s && s.amountIn);
                  return (
                    <tr key={id}>
                      <td className="addr">
                        <Address value={addressOf(id)} />
                      </td>
                      <td>
                        <span className={`job-cell ${o.tone}`}>{o.label}</span>
                        {r && r.error ? <div className="hint">{r.error}</div> : null}
                      </td>
                      <td>
                        <span className="bal">{amountIn && amountIn !== '0' ? showUnits(amountIn, 18) : '—'}</span>
                      </td>
                      <td>
                        <span className="bal">
                          {r && r.received !== null && r.received !== undefined ? showUnits(r.received, quote.decimals) : '—'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        open={confirm}
        danger={!dryRun}
        title={dryRun ? 'Sell the token (dry run)?' : 'Sell the token?'}
        confirmLabel={dryRun ? 'Start (dry run)' : 'Start selling'}
        onConfirm={() => {
          setConfirm(false);
          start();
        }}
        onCancel={() => setConfirm(false)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: nothing will be broadcast</h3>
          </div>
        )}
        <div className="modal-facts">
          <Fact label="Token" mono>
            {token}
          </Fact>
          <Fact label="Wallets">{chosen.size}</Fact>
          <Fact label="Amount">{pct}% of each wallet&apos;s tokens</Fact>
          <Fact label="Proceeds to">{recipient === 'dev' ? 'the dev wallet' : 'each wallet'}</Fact>
        </div>
        {!dryRun && <p>This sells real tokens for real funds.</p>}
      </Modal>
    </Step>
  );
}
