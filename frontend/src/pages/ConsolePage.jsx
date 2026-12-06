import { useCallback, useEffect, useMemo, useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
// App imports this page, so HYPE is only read inside the component (never at
// module load), after both modules have finished evaluating.
import { HYPE } from '../App.jsx';
import DevWalletPanel from '../components/DevWalletPanel.jsx';
import WalletsPanel from '../components/WalletsPanel.jsx';
import FundPanel from '../components/FundPanel.jsx';
import LaunchForm from '../components/LaunchForm.jsx';
import LaunchResult from '../components/LaunchResult.jsx';
import SellPanel from '../components/SellPanel.jsx';
import SweepPanel from '../components/SweepPanel.jsx';
import RecentJobsPanel from '../components/RecentJobsPanel.jsx';
import HistoryPanel from '../components/HistoryPanel.jsx';
import ActivityPanel from '../components/ActivityPanel.jsx';
import { loadId, saveId } from '../lib/savedJob.js';
import { isPositive } from '../lib/amounts.js';
import { STEPS, TRANSFER_PANELS, stepModel, stepState, transferState, visibleSteps } from '../lib/consoleSteps.js';

const { isAddress } = units;
const JOB_KEY = 'montra-launcher.launchJob';
// The panels quote step numbers in their prose ("fund them in step 3").
const NUMS = Object.fromEntries(STEPS.map((s) => [s.key, s.n]));

// The readout is the toast: strings only, and a failure was already announced
// by the api client, so an "ERROR:" line is not announced a second time.
function report(message) {
  if (typeof message === 'string' && message && !message.startsWith('ERROR')) api.notify(message, 'ok');
}

/**
 * The whole console. Every panel is mounted once per scope, here (the launch panels
 * and the four transfer panels), and the active view only decides which are visible
 * (`hidden`, never unmounted), so a running job's poll survives a tab switch.
 */
export default function ConsolePage({ view, hidden = false, onFacts, health, menu, quote: quoteAddress, setQuote, dryRun, live }) {
  const [data, setData] = useState({ dev: null, wallets: [] });
  const [loaded, setLoaded] = useState(false);
  // The Transfer tab's own wallets: dev = the source wallet, wallets = the destinations.
  const [transferData, setTransferData] = useState({ dev: null, wallets: [] });
  const [transferLoaded, setTransferLoaded] = useState(false);
  const [token, setToken] = useState('');
  const [history, setHistory] = useState([]);
  const [jobId, setJobIdState] = useState(() => loadId(JOB_KEY));

  const native = useMemo(() => ({ address: HYPE, symbol: 'HYPE', decimals: 18, native: true }), []);
  const quotes = (menu && menu.quotes) || [native];
  // The app-level quote is the single source: this page only reads it and asks App to change it.
  const quote =
    quotes.find((q) => String(q.address).toLowerCase() === String(quoteAddress).toLowerCase()) || native;
  const quoteArg = quote.native ? undefined : quote.address;
  const tokenArg = isAddress(token) ? token : undefined;

  const reload = useCallback(async () => {
    const out = await api.wallets({ quote: quoteArg, token: tokenArg });
    setData({ dev: out.dev || null, wallets: out.wallets || [] });
    setLoaded(true);
    return out;
  }, [quoteArg, tokenArg]);
  useEffect(() => {
    reload().catch(() => setLoaded(true));
  }, [reload]);

  const reloadTransfer = useCallback(async () => {
    const out = await api.wallets({ quote: quoteArg, scope: 'transfer' });
    setTransferData({ dev: out.dev || null, wallets: out.wallets || [] });
    setTransferLoaded(true);
    return out;
  }, [quoteArg]);
  useEffect(() => {
    reloadTransfer().catch(() => setTransferLoaded(true));
  }, [reloadTransfer]);

  const loadHistory = useCallback(async () => {
    try {
      const { launches } = await api.launches();
      setHistory(launches || []);
      return launches || [];
    } catch {
      return [];
    }
  }, []);

  // The token box starts from the latest launch, so a sell or sweep of what was
  // just launched needs no copy and paste. Only while the operator has typed nothing.
  useEffect(() => {
    let cancelled = false;
    loadHistory().then((list) => {
      const last = list.find((l) => l && l.token);
      if (cancelled || !last) return;
      setToken((cur) => cur || last.token);
    });
    return () => {
      cancelled = true;
    };
  }, [loadHistory]);

  const setJobId = (id) => {
    setJobIdState(id);
    saveId(JOB_KEY, id);
  };
  const onLaunched = (job) => {
    setJobId(job.id);
    // The history line appears once the job records it; refresh now and again shortly.
    loadHistory();
    setTimeout(loadHistory, 4000);
  };
  // The token a launch landed on becomes the sell and sweep token.
  const onLaunchToken = useCallback(
    (t) => {
      setToken((cur) => (cur === t ? cur : t));
      loadHistory();
    },
    [loadHistory]
  );

  const { dev, wallets } = data;
  const all = dev ? [dev, ...wallets] : wallets;
  const maxWallets = (health && health.maxWallets) || 25;
  const explorer = (health && health.explorer) || '';
  const admin = Boolean(health && health.admin);
  const me = (health && health.user) || '';
  const credential = health ? me || 'local' : '';

  const hasDev = Boolean(dev);
  const walletCount = wallets.length;
  // Every bundle wallet holds HYPE. A balance that was not read is not funded.
  const funded = walletCount > 0 && wallets.every((w) => isPositive(w.hype));
  const hasToken = isAddress(token);
  // The launch record of the token in the box, matched by address. Its symbol and
  // whether it launched are both read off it, never stored beside the token, so
  // neither can describe a different token than the one in the box — and an old
  // launch of some other token does not mark this run's launch as done.
  const tokenLaunch = useMemo(() => {
    if (!hasToken) return null;
    const want = token.toLowerCase();
    return history.find((l) => l && l.token && String(l.token).toLowerCase() === want) || null;
  }, [history, token, hasToken]);
  const launched = Boolean(tokenLaunch);
  const tokenSymbol = (tokenLaunch && tokenLaunch.params && tokenLaunch.params.symbol) || '';
  // Primitive deps, not an object, so reporting upward cannot loop.
  useEffect(() => {
    if (onFacts) onFacts({ hasDev, walletCount, funded, launched, hasToken });
  }, [onFacts, hasDev, walletCount, funded, launched, hasToken]);
  const facts = { hasDev, walletCount, funded, launched, hasToken };

  const visible = visibleSteps(view);
  const show = (key) => visible.some((s) => s.key === key);
  const model = stepModel(view, facts);
  const byKey = new Map(model.map((s) => [s.key, s]));
  const lastKey = visible.length ? visible[visible.length - 1].key : null;
  // The launch panels are launch-only now, so the 'Transfer' branch below only
  // labels panels that are hidden on that view; the transfer panels build their own
  // steps (tStep). Kept so a launch panel is never numbered on the transfer view.
  const step = (key) => {
    const s = byKey.get(key) || { ...STEPS.find((x) => x.key === key), state: stepState(key, facts) };
    const numbered = view !== 'transfer';
    return {
      n: numbered ? s.n : null,
      label: numbered ? undefined : 'Transfer',
      id: s.id,
      title: s.title,
      state: s.state,
      last: key === lastKey,
    };
  };

  const tState = (key) => transferState(key, { hasSource: Boolean(transferData.dev), destCount: transferData.wallets.length });
  const tStep = (key, last = false) => {
    const p = TRANSFER_PANELS.find((x) => x.key === key);
    return { n: null, label: 'Transfer', id: p.id, title: p.title, state: tState(key), last };
  };
  const transferAll = transferData.dev ? [transferData.dev, ...transferData.wallets] : transferData.wallets;

  // `sequence` is what spaces the steps: a grid gap reaches only a container's
  // direct children, and the panel wrappers below are this root's. A hidden
  // wrapper is `display: none` and takes no gap.
  return (
    <div className="sequence" hidden={hidden}>
      <div className="row">
        <span className="ctl-label">Quote</span>
        {/* One quote for both tabs; only its wording follows the view, since
            nothing on the Transfer tab launches or buys. */}
        <select
          value={quote.address}
          onChange={(e) => setQuote(e.target.value)}
          title={view === 'transfer' ? 'the asset the send and the sweep move' : 'the asset the launch is priced in'}
        >
          {quotes.map((q) => (
            <option key={q.address} value={q.address}>
              {q.symbol}
            </option>
          ))}
        </select>
        <span className="hint">
          {quote.native
            ? 'HYPE is the gas token and the default quote'
            : view === 'transfer'
              ? `${quote.symbol} is an ERC-20 quote: the send and the sweep move it beside HYPE`
              : `${quote.symbol} is an ERC-20 quote: funding sends HYPE for gas and ${quote.symbol} for the buy`}
        </span>
      </div>
      {/* At the top, where the panels it is about start, not under the records. */}
      {!(view === 'transfer' ? transferLoaded : loaded) && <p className="hint">loading wallets…</p>}

      <div hidden={view !== 'transfer'}>
        <DevWalletPanel
          scope="transfer"
          step={tStep('source')}
          dev={transferData.dev}
          wallets={transferAll}
          quote={quote}
          explorer={explorer}
          reload={reloadTransfer}
          report={report}
        />
      </div>
      <div hidden={view !== 'transfer'}>
        <WalletsPanel
          scope="transfer"
          step={tStep('dest')}
          wallets={transferData.wallets}
          allWallets={transferAll}
          quote={quote}
          maxWallets={maxWallets}
          reload={reloadTransfer}
          report={report}
          nums={{}}
        />
      </div>
      <div hidden={view !== 'transfer'}>
        <FundPanel
          scope="transfer"
          step={tStep('send')}
          dev={transferData.dev}
          wallets={transferData.wallets}
          quote={quote}
          dryRun={dryRun}
          reload={reloadTransfer}
          report={report}
          nums={{}}
        />
      </div>
      <div hidden={view !== 'transfer'}>
        <SweepPanel
          scope="transfer"
          step={tStep('sweep', true)}
          wallets={transferData.wallets}
          quote={quote}
          dryRun={dryRun}
          reload={reloadTransfer}
          report={report}
          nums={{}}
        />
      </div>

      <div hidden={!show('dev')}>
        <DevWalletPanel
          step={step('dev')}
          dev={dev}
          wallets={all}
          quote={quote}
          explorer={explorer}
          reload={reload}
          report={report}
        />
      </div>
      <div hidden={!show('wallets')}>
        <WalletsPanel
          step={step('wallets')}
          wallets={wallets}
          allWallets={all}
          quote={quote}
          token={token}
          setToken={setToken}
          tokenSymbol={tokenSymbol}
          maxWallets={maxWallets}
          reload={reload}
          report={report}
          nums={NUMS}
        />
      </div>
      <div hidden={!show('fund')}>
        <FundPanel
          step={step('fund')}
          dev={dev}
          wallets={wallets}
          quote={quote}
          dryRun={dryRun}
          reload={reload}
          report={report}
          nums={NUMS}
        />
      </div>
      <div hidden={!show('launch')}>
        <LaunchForm
          step={step('launch')}
          menu={menu}
          quote={quote}
          quotes={quotes}
          setQuote={setQuote}
          wallets={wallets}
          dev={dev}
          dryRun={dryRun}
          live={live}
          onLaunched={onLaunched}
          report={report}
          nums={NUMS}
        />
      </div>
      <div hidden={!show('result')}>
        <LaunchResult
          step={step('result')}
          jobId={jobId}
          onToken={onLaunchToken}
          onGone={() => setJobId(null)}
          report={report}
        />
      </div>
      <div hidden={!show('sell')}>
        <SellPanel
          step={step('sell')}
          token={token}
          setToken={setToken}
          wallets={all}
          quote={quote}
          dryRun={dryRun}
          reload={reload}
          report={report}
        />
      </div>
      <div hidden={!show('sweep')}>
        <SweepPanel
          step={step('sweep')}
          wallets={wallets}
          quote={quote}
          token={token}
          tokenSymbol={tokenSymbol}
          dryRun={dryRun}
          reload={reload}
          report={report}
          nums={NUMS}
        />
      </div>
      <div>
        <RecentJobsPanel dryRun={dryRun} report={report} />
      </div>
      <div hidden={view !== 'launch'}>
        <HistoryPanel entries={history} explorer={explorer} />
      </div>
      <div hidden={view !== 'launch'}>
        <ActivityPanel credential={credential} admin={admin} me={me} />
      </div>
    </div>
  );
}
