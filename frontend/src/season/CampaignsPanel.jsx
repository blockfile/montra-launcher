import { useEffect, useRef, useState } from 'react';
import Step from '../components/Step.jsx';
import { Busy } from '../components/Section.jsx';
import Modal, { Fact } from '../components/Modal.jsx';
import Address from '../components/Address.jsx';
import { showUnits } from '../lib/amounts.js';
import * as season from './api.js';
import { ago, clock, gapText, plural } from './time.js';

const TONE = { halted: 'danger', paused: 'warn' };
// A due time this far in the past, on a running campaign, is no longer "about to send".
const OVERDUE_MS = 2 * 60_000;

/** Everything about a campaign that changes when it does something: when it moves, its transfer list is stale. */
const signature = (c) => `${c.status}:${c.funded}:${c.deposited}:${c.pending}:${c.abandoned}:${c.simulated}:${c.consecutiveFailures}`;

const STATUS_AT = { paused: 'pausedAt', halted: 'haltedAt', complete: 'completedAt', cancelled: 'cancelledAt' };

function transferState(t, now) {
  const tries = (t.attempts && t.attempts.length) || 0;
  switch (t.status) {
    case 'funded':
      return (
        <>
          funded <span className="hint">{ago(t.fundedAt, now)}</span>
        </>
      );
    case 'deposited':
      return (
        <>
          deposited <span className="hint">· waiting for Relay</span>
        </>
      );
    case 'simulated':
      return <span className="hint">simulated · dry run</span>;
    case 'abandoned':
      return <span className="bal short">abandoned after {plural(tries, 'try', 'tries')}</span>;
    default:
      return tries ? (
        <>
          waiting <span className="hint">· {plural(tries, 'failed try', 'failed tries')}</span>
        </>
      ) : (
        'waiting'
      );
  }
}

/**
 * Step 4: watch the campaigns.
 *
 * A card per campaign. The title and the line under it answer "is this one fine"; the
 * counts say how far along it is; the schedule and the transfer list are read from the
 * server only when a card is opened, because they are the expensive part.
 *
 * A campaign runs on the server. Closing this page changes nothing.
 */
export default function CampaignsPanel({ step, campaigns, explorer, reload, report }) {
  const [busy, setBusy] = useState('');
  const [cancelling, setCancelling] = useState(null);
  const [open, setOpen] = useState({});
  const [details, setDetails] = useState({});
  const [detailError, setDetailError] = useState({});
  const fetched = useRef(new Map());
  const [now, setNow] = useState(() => Date.now());

  // "next due 15:12" and "overdue" are judged on the clock, so the clock has to tick.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // The full campaign (transfers and all) for every OPEN card, re-read only when its summary moved.
  useEffect(() => {
    let cancelled = false;
    for (const c of campaigns) {
      if (!open[c.id]) continue;
      const sig = signature(c);
      if (fetched.current.get(c.id) === sig) continue;
      fetched.current.set(c.id, sig);
      season
        .campaign(c.id)
        .then((out) => {
          if (cancelled) return;
          setDetails((d) => ({ ...d, [c.id]: out.campaign }));
          setDetailError((e) => ({ ...e, [c.id]: '' }));
        })
        .catch((err) => {
          // Forget the signature so the next poll, or the next open, tries again.
          fetched.current.delete(c.id);
          if (!cancelled) setDetailError((e) => ({ ...e, [c.id]: err.message }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [campaigns, open]);

  async function act(what, fn, said) {
    setBusy(what);
    try {
      await fn();
      report(said);
      await reload();
    } catch {
      // A refusal was already announced by the api client.
    } finally {
      setBusy('');
    }
  }

  const link = (address) => (explorer ? `${explorer}/address/${address}` : '');
  const count = (status) => campaigns.filter((c) => c.status === status).length;
  const halted = count('halted');
  // Seed wallets only: a split pays funding wallets and would inflate the figure.
  const seasonOnly = campaigns.filter((c) => c.kind !== 'split');
  const totalFunded = seasonOnly.reduce((n, c) => n + (c.funded || 0), 0);
  const totalPlanned = seasonOnly.reduce((n, c) => n + (c.total || 0), 0);

  if (!campaigns.length) {
    return (
      <Step {...step}>
        <p className="lede">Every campaign and split, and what each one is doing now.</p>
        <p className="hint">
          Nothing has been started. Plan a campaign in step 3. It keeps going here across restarts: the schedule is on the
          server, so this page can be closed.
        </p>
      </Step>
    );
  }

  return (
    <Step {...step}>
      <p className="lede">
        Every campaign and split, and what each one is doing now. Closing this page changes nothing: the schedule lives on
        the server and survives a restart.
      </p>

      <div className="stats">
        <div className="stat">
          <span>Campaigns</span>
          <b>{campaigns.length}</b>
          <span className="stat-of">
            {['running', 'paused', 'complete', 'cancelled']
              .filter((s) => count(s))
              .map((s) => `${count(s)} ${s}`)
              .join(', ') || 'none active'}
          </span>
        </div>
        <div className={`stat ${halted ? 'bad' : ''}`}>
          <span>Halted</span>
          <b>{halted}</b>
        </div>
        <div className="stat ok">
          <span>Seed wallets funded</span>
          <b>
            {totalFunded} <span className="stat-of">of {totalPlanned}</span>
          </b>
        </div>
      </div>

      <div className="scroll-y" style={{ maxHeight: 720, overflowY: 'auto' }}>
        {campaigns.map((c) => {
          const full = details[c.id];
          const transfers = (full && full.transfers) || [];
          const running = c.status === 'running';
          const overdue = running && !c.inFlight && c.nextDueAt !== null && c.nextDueAt < now - OVERDUE_MS;
          const stalled = running && !c.armed && !c.inFlight;
          const lastFunded = transfers.reduce((latest, t) => (t.fundedAt && (!latest || t.fundedAt > latest) ? t.fundedAt : latest), null);
          const statusAt = STATUS_AT[c.status] ? c[STATUS_AT[c.status]] : null;
          const isOpen = Boolean(open[c.id]);
          return (
            <div className={`notice ${TONE[c.status] || ''}`.trim()} key={c.id}>
              <h3>
                {c.name}
                {c.kind === 'split' && <span className="fund-state">split</span>}
                {c.dryRun && <span className="fund-state is-part">dry run</span>}
                <span className={`fund-state ${running ? 'is-wait' : c.status === 'complete' ? 'is-in' : ''}`}>
                  {c.status}
                  {c.inFlight ? ' · sending' : ''}
                </span>
              </h3>

              <ul>
                <li>
                  <b>{c.funded}</b> of {c.total} funded
                  {c.deposited > 0 && (
                    <>
                      {' '}
                      · <b>{c.deposited}</b> deposited, waiting for Relay
                    </>
                  )}
                  {' '}· <b>{c.pending}</b> waiting
                  {c.abandoned > 0 && (
                    <>
                      {' '}
                      · <b className="is-bad">{c.abandoned} abandoned</b>
                    </>
                  )}
                  {c.simulated > 0 && (
                    <>
                      {' '}
                      · <b>{c.simulated}</b> simulated
                    </>
                  )}
                  {' '}· {showUnits(c.totalWei)} HYPE planned
                </li>

                {/* Whether it is still moving. The counts above say how far along it is. */}
                <li>
                  {running && c.relayWait ? (
                    <>
                      <b className="is-bad">waiting for Relay</b> since {clock(c.relayWait.since, now)} ({ago(c.relayWait.since, now)}): {c.relayWait.error}.
                      It will retry at {clock(c.relayWait.retryAt, now) || 'the next slot'}; no attempt is used and nothing is counted as a failure.
                    </>
                  ) : running && c.nextDueAt !== null ? (
                    <b className={overdue ? 'is-bad' : 'is-next'}>
                      {overdue ? `overdue since ${clock(c.nextDueAt, now)}` : `next due ${clock(c.nextDueAt, now)}`}
                    </b>
                  ) : running ? (
                    'nothing left to send'
                  ) : (
                    <>
                      {c.status}
                      {statusAt ? ` since ${clock(statusAt, now)}` : ''}, nothing scheduled
                      {c.deposited > 0 ? `; ${plural(c.deposited, 'deposit')} still with Relay, and the fill checks continue` : ''}
                    </>
                  )}
                  {stalled && (
                    <>
                      {' '}
                      · <b className="is-bad">no timer armed</b>: pause and resume it, or restart the server
                    </>
                  )}
                  {lastFunded ? ` · last funded ${ago(lastFunded, now)}` : ''}
                  {c.consecutiveFailures > 0 && ` · ${plural(c.consecutiveFailures, 'failure')} in a row (3 halt the campaign)`}
                </li>

                {/* A halt or pause reason is never folded away: it is why the campaign stopped. */}
                {c.haltReason && (
                  <li>
                    <b className="is-bad">Halted:</b> {c.haltReason}
                  </li>
                )}
                {c.pauseReason && (
                  <li>
                    <b>Paused:</b> {c.pauseReason}
                  </li>
                )}
              </ul>

              <div className="row" style={{ marginTop: 8 }}>
                <Busy busy={busy === `pause:${c.id}`} className="ghost" disabled={!running || Boolean(busy)} onClick={() => act(`pause:${c.id}`, () => season.pause(c.id), `"${c.name}" paused`)}>
                  Pause
                </Busy>
                <Busy
                  busy={busy === `resume:${c.id}`}
                  className="ghost"
                  disabled={(c.status !== 'paused' && c.status !== 'halted') || Boolean(busy)}
                  onClick={() => act(`resume:${c.id}`, () => season.resume(c.id), `"${c.name}" resumed`)}
                >
                  Resume
                </Busy>
                <button type="button" className="ghost danger" disabled={c.status === 'cancelled' || c.status === 'complete' || Boolean(busy)} onClick={() => setCancelling(c)}>
                  Cancel
                </button>
                <button type="button" className="quiet" onClick={() => setOpen((o) => ({ ...o, [c.id]: !o[c.id] }))}>
                  {isOpen ? 'Hide the schedule' : 'Schedule and transfers'}
                </button>
                <span className="hint">
                  from <Address value={c.funderAddress} plain href={c.funderAddress ? link(c.funderAddress) : ''} />
                  {c.params ? ` · ${plural(c.params.days, 'day')}, gaps ${gapText(c.params.gapMinMs)} to ${gapText(c.params.gapMaxMs)}` : ''}
                </span>
              </div>

              {isOpen && !full && <p className="hint">{detailError[c.id] ? `The schedule could not be read: ${detailError[c.id]}` : 'reading the schedule…'}</p>}
              {isOpen && full && (
                <div style={{ marginTop: 12 }}>
                  {(full.byDay || []).map((d) => {
                    const rows = transfers.filter((t) => t.day === d.day);
                    const done = rows.filter((t) => t.status === 'funded').length;
                    const failures = rows.flatMap((t) => t.attempts || []).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
                    return (
                      <details className="disperse-panel" key={d.day} style={{ marginTop: 6 }}>
                        <summary>
                          Day {d.day}{' '}
                          <span className="hint">
                            {plural(d.count, 'wallet')} · {showUnits(d.totalWei)} HYPE · {done}/{rows.length} funded
                          </span>
                        </summary>
                        <div className="table-scroll scroll-y" style={{ maxHeight: 360, overflowY: 'auto' }}>
                          <table className="wallet-list">
                            <thead>
                              <tr>
                                <th>Wallet</th>
                                <th>HYPE</th>
                                <th>Due</th>
                                <th>Status</th>
                                <th>Deposit</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((t) => (
                                <tr key={t.id}>
                                  <td className="addr">
                                    <Address value={t.address} plain href={link(t.address)} />
                                  </td>
                                  <td>
                                    <span className="bal">{showUnits(t.amountWei)}</span>
                                  </td>
                                  <td>{clock(t.dueAt, now) || '—'}</td>
                                  <td>{transferState(t, now)}</td>
                                  <td>
                                    {t.step && t.step.hash && explorer ? (
                                      <a href={`${explorer}/tx/${t.step.hash}`} target="_blank" rel="noopener noreferrer">
                                        tx
                                      </a>
                                    ) : (
                                      <span className="hint">—</span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {/* The last thing that went wrong on this day, in full: only the error says whether it is this wallet or Relay. */}
                        {failures.length > 0 && <p className="hint">last failure: {failures[failures.length - 1].error}</p>}
                      </details>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Modal
        open={Boolean(cancelling)}
        danger
        title="Cancel this campaign?"
        question={null}
        confirmLabel="Cancel the campaign"
        cancelLabel="Keep it"
        onConfirm={async () => {
          const c = cancelling;
          setCancelling(null);
          await act(`cancel:${c.id}`, () => season.cancel(c.id), `"${c.name}" cancelled`);
        }}
        onCancel={() => setCancelling(null)}
      >
        {cancelling && (
          <div className="modal-facts">
            <Fact label="Campaign">{cancelling.name}</Fact>
            <Fact label="Funded so far">
              {cancelling.funded} of {cancelling.total}
            </Fact>
            <Fact label="Left unsent">{plural(cancelling.pending, 'wallet')}</Fact>
            {cancelling.deposited > 0 && <Fact label="With Relay">{plural(cancelling.deposited, 'deposit')}, still watched</Fact>}
          </div>
        )}
        <p>
          <b>Cancelling is final.</b> A cancelled campaign cannot be resumed, and every wallet it has not reached stays
          unfunded{cancelling && cancelling.kind !== 'split' ? ' and stays claimed, so no later campaign can take it' : ''}. Pause instead
          if the plan is right and the moment is wrong.
        </p>
      </Modal>
    </Step>
  );
}
