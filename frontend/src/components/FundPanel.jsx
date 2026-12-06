import { useCallback, useEffect, useMemo, useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Modal, { Fact } from './Modal.jsx';
import Address from './Address.jsx';
import JobTable from './JobTable.jsx';
import { usePollJob } from '../lib/usePollJob.js';
import { fundRows, fundTotals, splitEvenly } from '../lib/fundPlan.js';
import { fundKeys } from '../lib/stepCell.js';
import { showUnits } from '../lib/amounts.js';
import { scopeOf } from '../lib/scopes.js';
import { sendSummary } from '../lib/sendSummary.js';
import { sentAmounts } from '../lib/rowAmounts.js';
import { loadId, saveId } from '../lib/savedJob.js';

const { parseUnits, formatUnits } = units;

// Every sentence that differs by scope lives here; the JSX only reads it.
const COPY = {
  launch: {
    lede: 'Fund the bundle wallets straight from the dev wallet. The sends go out one at a time as a job: it can be stopped, and resumed without paying anyone twice.',
    empty: (nums) => `Generate bundle wallets in step ${nums.wallets} on the Launch tab first.`,
    noSource: (nums) => `No dev wallet yet — generate or import one in step ${nums.dev || 1}.`,
    modeHint: 'Top up sends only the difference from what the wallet holds',
    sourceOf: "of the dev wallet's",
    shortIn: 'in the dev wallet. Deposit more, or lower the amounts.',
    budget: 'Dev wallet',
    title: 'Fund the bundle wallets?',
    real: 'This sends real funds from the dev wallet.',
    shortTitle: 'The dev wallet is short',
  },
  // The Launch tab with its Route set to Relay.
  launchRelay: {
    lede: 'Fund the bundle wallets through Relay. The dev wallet pays one Relay deposit per wallet, and a Relay solver pays the wallet, so on chain the wallets are not paid by the dev wallet. Relay itself still lists who paid whom. About four wallets a minute; the job can be stopped and resumed without paying a completed wallet twice.',
    empty: (nums) => `Generate bundle wallets in step ${nums.wallets} on the Launch tab first.`,
    noSource: (nums) => `No dev wallet yet — generate or import one in step ${nums.dev || 1}.`,
    modeHint: 'Exact: Relay delivers the amount shown. Top up: only what each wallet is missing, and a wallet already holding it is skipped. Fees and gas are paid by the dev wallet.',
    sourceOf: "of the dev wallet's",
    shortIn: 'in the dev wallet. Deposit more, or lower the amounts.',
    budget: 'Dev wallet',
    title: 'Fund the bundle wallets through Relay?',
    real: 'This sends real funds from the dev wallet through Relay. Each wallet receives the amount shown (Exact) or what it is missing of it (Top up); Relay fees (about 0.0005 HYPE a wallet) and gas are paid on top.',
    shortTitle: 'The dev wallet is short',
  },
  transfer: {
    lede: 'Send through Relay from the source wallet to the destination wallets. The source pays one Relay deposit per wallet; Relay solvers deliver the requested HYPE. The job can be stopped and resumed without paying a completed wallet twice, and a new send is refused for a wallet Relay is still paying.',
    empty: () => 'Add destination wallets above first.',
    noSource: () => 'No source wallet yet — generate or import one first.',
    modeHint: 'Exact: Relay delivers the amount shown. Top up: only what each wallet is missing, and a wallet already holding it is skipped. Fees and gas are paid by the source.',
    sourceOf: "of the source wallet's",
    shortIn: 'in the source wallet. Deposit more, or lower the amounts.',
    budget: 'Source wallet',
    title: 'Send to the destination wallets?',
    real: 'This sends real funds from the source wallet through Relay. Each destination receives the amount shown (Exact) or what it is missing of it (Top up); Relay fees and gas are paid on top.',
    shortTitle: 'The source wallet is short',
  },
};

// A job in one of these states can be resumed; a running one can only be stopped.
const RESUMABLE = new Set(['planned', 'failed', 'stopped', 'needs-reconcile']);

const big = (wei) => BigInt(wei || 0);

/**
 * Fund the bundle wallets straight from the dev wallet: a server-held job, one
 * send at a time, with its own ledger. This panel only sizes it and watches it.
 *
 * Exact sends precisely what each row says. Top up sends only the difference
 * between the row and what the wallet already holds, worked out on the server.
 */
export default function FundPanel({ scope, step, dev, wallets, quote, dryRun, reload, report, nums = {} }) {
  const sc = scopeOf(scope);
  const erc20 = Boolean(quote && !quote.native);
  // Direct or through Relay, where the scope offers both. Relay moves HYPE only, so an ERC-20
  // quote leaves only Direct.
  const [viaPick, setViaPick] = useState(sc.routes.fund[0]);
  const chooses = sc.routes.fund.length > 1;
  const via = chooses ? (erc20 ? 'direct' : viaPick) : sc.routes.fund[0];
  const copy = sc.name === 'launch' && via === 'relay' ? COPY.launchRelay : COPY[sc.name];
  const decimals = quote ? quote.decimals : 18;
  const symbol = quote ? quote.symbol : 'HYPE';

  const [entries, setEntries] = useState({});
  const [hypeTotal, setHypeTotal] = useState('');
  const [quoteTotal, setQuoteTotal] = useState('');
  const [mode, setMode] = useState('exact');
  const [approveQuote, setApproveQuote] = useState(true);
  const [jobId, setJobIdState] = useState(() => loadId(sc.jobKeys.fund));
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null); // 'start' | 'resume'
  const [conflict, setConflict] = useState('');
  const [budget, setBudget] = useState(null);

  const setJobId = (id) => {
    setJobIdState(id);
    saveId(sc.jobKeys.fund, id);
  };

  const job = usePollJob(api.fundJob, jobId, { onGone: () => setJobId(null) });
  const running = Boolean(job && job.status === 'running');
  const canResume = Boolean(job && RESUMABLE.has(job.status));

  const hasDev = Boolean(dev);
  const loadBudget = useCallback(async () => {
    // The route reads the dev wallet's sends, so there is nothing to ask before it exists.
    if (!hasDev) return setBudget(null);
    try {
      setBudget(await api.budget(sc.name));
    } catch {
      setBudget(null);
    }
  }, [hasDev, sc.name]);
  // Re-read when a job changes state: its mined sends count against the limit.
  useEffect(() => {
    loadBudget();
  }, [loadBudget, job && job.status]);

  // A finished job changes the balances the totals are weighed against.
  useEffect(() => {
    if (job && job.status !== 'running') reload().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job && job.status]);

  // An amount typed for one quote token must never silently mean another.
  const quoteAddr = quote ? quote.address : '';
  useEffect(() => {
    setEntries((prev) => {
      const next = {};
      for (const [id, e] of Object.entries(prev)) next[id] = { ...e, quote: '' };
      return next;
    });
    setQuoteTotal('');
  }, [quoteAddr]);

  const setEntry = (id, patch) => setEntries((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }));

  // Never a thrown error in render: a half-typed amount shows as a message instead.
  const plan = useMemo(() => {
    const targets = fundRows(wallets, entries, { erc20 });
    try {
      const totals = fundTotals(targets, decimals);
      // Top up sends the difference only, so the source needs just that. The same
      // helper feeds the From -> To line, so the two cannot disagree.
      const sum = (list) => list.reduce((n, v) => n + BigInt(v), 0n);
      const needHype = sum(sentAmounts({ mode, wallets, entries, decimals: 18, field: 'hype' }));
      const needQuote = sum(sentAmounts({ mode, wallets, entries, decimals, field: 'quote' }));
      return { targets, totals, needHype, needQuote, error: '' };
    } catch (err) {
      return { targets, totals: null, needHype: 0n, needQuote: 0n, error: err.message };
    }
  }, [wallets, entries, mode, erc20, decimals]);

  const devHype = big(dev && dev.hype);
  const devQuote = big(dev && dev.quote);
  const shortHype = plan.needHype > devHype ? plan.needHype - devHype : 0n;
  const shortQuote = erc20 && plan.needQuote > devQuote ? plan.needQuote - devQuote : 0n;
  const short = shortHype > 0n || shortQuote > 0n;

  // The From → To line: what the rows say, before gas, weighed against the source. A wallet sent
  // only the ERC-20 quote is still one of the "N of M" wallets.
  const hypeSent = sentAmounts({ mode, wallets, entries, decimals: 18, field: 'hype' });
  const quoteSent = sentAmounts({ mode, wallets, entries, decimals, field: 'quote' });
  const route = sendSummary({ sourceHype: dev && dev.hype, amounts: hypeSent, quoteAmounts: erc20 ? quoteSent : [] });
  const quoteRoute = sendSummary({ sourceHype: dev && dev.quote, amounts: quoteSent });

  function split(column) {
    const total = column === 'hype' ? hypeTotal : quoteTotal;
    try {
      const parts = splitEvenly(total, wallets.length, column === 'hype' ? 18 : decimals);
      setEntries((prev) => {
        const next = { ...prev };
        wallets.forEach((w, i) => {
          next[w.id] = { ...(next[w.id] || {}), [column]: parts[i] };
        });
        return next;
      });
    } catch (err) {
      api.notify(err.message, 'error');
    }
  }

  async function act(name, fn) {
    setBusy(name);
    setConflict('');
    try {
      await fn();
    } catch (err) {
      // The server's sentence was toasted; a 409 also stays on the panel,
      // because "resume the earlier job first" is the thing to act on.
      if (err.status === 409) setConflict(err.message);
    } finally {
      setBusy('');
    }
  }

  const start = () =>
    act('start', async () => {
      const out = await api.fund({
        quote: quote ? quote.address : undefined,
        mode,
        approveQuote: erc20 && sc.approvesRouter ? approveQuote : false,
        targets: plan.targets,
        ...(sc.name === 'transfer' ? { scope: sc.name } : {}),
        ...(chooses ? { route: via } : {}),
      });
      setJobId(out.job.id);
      report(dryRun ? 'dry-run fund job started' : 'fund job started');
    });

  const resume = () =>
    act('resume', async () => {
      await api.resumeFund(jobId);
      // The poll only restarts when the id changes, so nudge it by re-setting.
      setJobIdState(null);
      setTimeout(() => setJobIdState(jobId), 0);
      report('fund job resumed');
    });

  const stop = () =>
    act('stop', async () => {
      await api.stopFund(jobId);
      report('stop requested: the job ends after the send in flight');
    });

  const rows = wallets.map((w) => ({ id: w.id, address: w.address, label: w.label }));
  const plannedOf = (r, field) => {
    const t = job && job.data && Array.isArray(job.data.targets) ? job.data.targets.find((x) => x.walletId === r.id) : null;
    return Boolean(t && big(t[field]) > 0n);
  };
  const columns = [
    { title: 'HYPE', key: (r) => fundKeys(r.id).hype, planned: (r) => plannedOf(r, 'hypeWei') },
    ...(erc20
      ? [
          { title: symbol, key: (r) => fundKeys(r.id).quote, planned: (r) => plannedOf(r, 'quoteWei') },
          {
            title: 'Approval',
            key: (r) => fundKeys(r.id).approve,
            planned: (r) => Boolean(job && job.data && job.data.approveQuote) && plannedOf(r, 'quoteWei'),
          },
        ]
      : []),
  ];

  const nothing = plan.targets.length === 0;
  const blocked = !dev || nothing || Boolean(plan.error) || running;
  const budgetLine = budget ? `${copy.budget}: ${budget.used} of ${budget.limit} non-trade sends used in 24 h` : null;

  return (
    <Step {...step}>
      <p className="lede">{copy.lede}</p>

      {wallets.length === 0 ? (
        <p className="hint">{copy.empty(nums)}</p>
      ) : (
        <>
          {chooses && (
            <div className="row">
              <span className="ctl-label">Route</span>
              <label>
                <input type="radio" name={`${sc.name}-fund-route`} checked={via === 'direct'} disabled={running} onChange={() => setViaPick('direct')} /> Direct
              </label>
              <label>
                <input type="radio" name={`${sc.name}-fund-route`} checked={via === 'relay'} disabled={erc20 || running} onChange={() => setViaPick('relay')} /> Through Relay
              </label>
              <span className="hint">
                {erc20
                  ? `Relay moves HYPE only: with ${symbol} as the quote, the wallets are funded directly.`
                  : 'Direct: the dev wallet pays each wallet, visible on chain. Through Relay: a Relay solver pays them.'}
              </span>
            </div>
          )}

          <div className="row">
            <span className="ctl-label">Mode</span>
            <label>
              <input type="radio" name={`${sc.name}-fund-mode`} checked={mode === 'exact'} onChange={() => setMode('exact')} /> Exact
            </label>
            <label>
              <input type="radio" name={`${sc.name}-fund-mode`} checked={mode === 'topup'} onChange={() => setMode('topup')} /> Top up to
            </label>
            <span className="hint">{copy.modeHint}</span>
          </div>

          <div className="row">
            <span className="ctl-label">Split evenly</span>
            <input
              className="fund-input"
              placeholder="total HYPE"
              inputMode="decimal"
              value={hypeTotal}
              onChange={(e) => setHypeTotal(e.target.value)}
            />
            <button className="ghost" disabled={!hypeTotal} onClick={() => split('hype')}>
              Split HYPE evenly
            </button>
            {erc20 && (
              <>
                <input
                  className="fund-input"
                  placeholder={`total ${symbol}`}
                  inputMode="decimal"
                  value={quoteTotal}
                  onChange={(e) => setQuoteTotal(e.target.value)}
                />
                <button className="ghost" disabled={!quoteTotal} onClick={() => split('quote')}>
                  Split {symbol} evenly
                </button>
              </>
            )}
          </div>

          {dev && (
            <p className="hint fund-route">
              From <Address value={dev.address} /> · <span className="mono">{showUnits(dev.hype)}</span> HYPE →{' '}
              <span className="mono">{route.recipients}</span> of <span className="mono">{route.of}</span> wallets ·{' '}
              <span className={route.short > 0n ? 'bal partial' : undefined}>
                <span className="mono">{formatUnits(route.totalWei, 18, 6)}</span> HYPE
              </span>
              {erc20 && (
                <>
                  {' '}
                  +{' '}
                  <span className={quoteRoute.short > 0n ? 'bal partial' : undefined}>
                    <span className="mono">{formatUnits(quoteRoute.totalWei, decimals, 6)}</span> {symbol}
                  </span>
                </>
              )}{' '}
              (plus gas)
              {route.unread && ' — source balance unread'}
              {erc20 && quoteRoute.unread && ` — source ${symbol} balance unread`}
              {route.short > 0n && (
                <>
                  {' '}
                  — <span className="mono">{formatUnits(route.short, 18, 6)}</span> HYPE more than the source holds
                </>
              )}
              {quoteRoute.short > 0n && (
                <>
                  {' '}
                  — <span className="mono">{formatUnits(quoteRoute.short, decimals, 6)}</span> {symbol} more than the source holds
                </>
              )}
            </p>
          )}

          <div className="table-scroll">
            <table className="wallet-list">
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th>Holds HYPE</th>
                  <th>{mode === 'topup' ? 'HYPE to reach' : 'HYPE to send'}</th>
                  {erc20 && <th>Holds {symbol}</th>}
                  {erc20 && <th>{mode === 'topup' ? `${symbol} to reach` : `${symbol} to send`}</th>}
                </tr>
              </thead>
              <tbody>
                {wallets.map((w) => (
                  <tr key={w.id}>
                    <td className="addr">
                      <Address value={w.address} />
                    </td>
                    <td>
                      <span className="bal">{showUnits(w.hype)}</span>
                    </td>
                    <td>
                      <input
                        className="fund-input"
                        inputMode="decimal"
                        aria-label={`HYPE for ${w.address}`}
                        value={(entries[w.id] && entries[w.id].hype) || ''}
                        onChange={(e) => setEntry(w.id, { hype: e.target.value })}
                      />
                    </td>
                    {erc20 && (
                      <td>
                        <span className="bal">{showUnits(w.quote, decimals)}</span>
                      </td>
                    )}
                    {erc20 && (
                      <td>
                        <input
                          className="fund-input"
                          inputMode="decimal"
                          aria-label={`${symbol} for ${w.address}`}
                          value={(entries[w.id] && entries[w.id].quote) || ''}
                          onChange={(e) => setEntry(w.id, { quote: e.target.value })}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {erc20 && sc.approvesRouter && (
            <div className="row">
              <label>
                <input type="checkbox" checked={approveQuote} onChange={(e) => setApproveQuote(e.target.checked)} /> Approve
                quote for buys
              </label>
              <span className="hint">each funded wallet approves {symbol} for the Montra router, so its buy needs no extra step</span>
            </div>
          )}

          <div className="row">
            <span className="hint">
              {plan.error ? (
                <span className="job-total short">{plan.error}</span>
              ) : (
                <>
                  Sending {plan.targets.length} wallet{plan.targets.length === 1 ? '' : 's'}:{' '}
                  <b>{formatUnits(plan.needHype, 18, 6)} HYPE</b>
                  {erc20 && (
                    <>
                      {' '}
                      and <b>{formatUnits(plan.needQuote, decimals, 6)} {symbol}</b>
                    </>
                  )}
                  {dev && (
                    <>
                      {' '}
                      {copy.sourceOf} {showUnits(dev.hype)} HYPE{erc20 ? ` and ${showUnits(dev.quote, decimals)} ${symbol}` : ''}
                    </>
                  )}
                  , before gas.
                </>
              )}
            </span>
          </div>
          {short && (
            <p className="job-total short" role="alert">
              Short by {shortHype > 0n ? `${formatUnits(shortHype, 18, 6)} HYPE` : ''}
              {shortHype > 0n && shortQuote > 0n ? ' and ' : ''}
              {shortQuote > 0n ? `${formatUnits(shortQuote, decimals, 6)} ${symbol}` : ''} {copy.shortIn}
            </p>
          )}
          {budgetLine && <p className="hint">{budgetLine}</p>}

          {conflict && (
            <div className="notice danger" role="alert">
              <h3>The server refused to start</h3>
              <ul>
                <li>{conflict}</li>
                {canResume && <li>An earlier fund job can still be resumed below. Do that first.</li>}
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
            {/* Start is disabled without a source: say why, before anything about amounts. */}
            {!dev ? (
              <span className="hint">{copy.noSource(nums)}</span>
            ) : (
              nothing && <span className="hint">enter an amount for at least one wallet</span>
            )}
          </div>

          <JobTable job={job} rows={rows} columns={columns} />
        </>
      )}

      <Modal
        open={Boolean(confirm)}
        title={confirm === 'resume' ? 'Resume the fund job?' : copy.title}
        question={null}
        confirmLabel={confirm === 'resume' ? 'Resume funding' : dryRun ? 'Start (dry run)' : 'Start funding'}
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
              <Fact label="Wallets">{plan.targets.length}</Fact>
              {chooses && <Fact label="Route">{via === 'relay' ? 'Through Relay' : 'Direct'}</Fact>}
              <Fact label="Mode">{mode === 'topup' ? 'Top up to (sends the difference)' : 'Exact'}</Fact>
              <Fact label="HYPE">{formatUnits(plan.needHype, 18, 6)}</Fact>
              {erc20 && <Fact label={symbol}>{formatUnits(plan.needQuote, decimals, 6)}</Fact>}
              {erc20 && sc.approvesRouter && <Fact label="Approvals">{approveQuote ? 'yes' : 'no'}</Fact>}
              <Fact label="From" mono>
                {dev && dev.address}
              </Fact>
            </>
          )}
        </div>
        {!dryRun && <p>{copy.real}</p>}
        {short && (
          <div className="notice warn">
            <h3>{copy.shortTitle}</h3>
            <ul>
              <li>Some of these sends will be refused for lack of funds.</li>
            </ul>
          </div>
        )}
      </Modal>
    </Step>
  );
}
