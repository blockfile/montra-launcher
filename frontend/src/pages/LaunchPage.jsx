import { useCallback, useEffect, useMemo, useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
// App imports this page, so HYPE is only read inside the component (never at
// module load), after both modules have finished evaluating.
import { HYPE } from '../App.jsx';
import LaunchForm from '../components/LaunchForm.jsx';
import LaunchResult from '../components/LaunchResult.jsx';
import SellPanel from '../components/SellPanel.jsx';
import HistoryPanel from '../components/HistoryPanel.jsx';
import ActivityPanel from '../components/ActivityPanel.jsx';
import RecentJobsPanel from '../components/RecentJobsPanel.jsx';
import { loadId, saveId } from '../lib/savedJob.js';

const { isAddress } = units;
const JOB_KEY = 'montra-launcher.launchJob';
const NUMS = { launch: 5, result: 6, sell: 7 };

function report(message) {
  if (typeof message === 'string' && message && !message.startsWith('ERROR')) api.notify(message, 'ok');
}

const stateOf = (done, ready) => (done ? 'done' : ready ? 'now' : 'later');
const step = (key, title, state, extra = {}) => ({ n: NUMS[key], id: `launch-${key}`, title, state, ...extra });

export default function LaunchPage({ health, menu, quote: quoteAddress, setQuote, dryRun, live }) {
  const [data, setData] = useState({ dev: null, wallets: [] });
  const [token, setToken] = useState('');
  const [history, setHistory] = useState([]);
  const [jobId, setJobIdState] = useState(() => loadId(JOB_KEY));

  const native = useMemo(() => ({ address: HYPE, symbol: 'HYPE', decimals: 18, native: true }), []);
  const quotes = (menu && menu.quotes) || [native];
  // The app-level quote is the single source: this page only reads it and asks App to change it.
  const quote = quotes.find((q) => String(q.address).toLowerCase() === String(quoteAddress).toLowerCase()) || native;
  const quoteArg = quote.native ? undefined : quote.address;
  const tokenArg = isAddress(token) ? token : undefined;

  const reload = useCallback(async () => {
    const out = await api.wallets({ quote: quoteArg, token: tokenArg });
    setData({ dev: out.dev || null, wallets: out.wallets || [] });
    return out;
  }, [quoteArg, tokenArg]);
  useEffect(() => {
    reload().catch(() => {});
  }, [reload]);

  const loadHistory = useCallback(async () => {
    try {
      const { launches } = await api.launches();
      setHistory(launches || []);
      return launches || [];
    } catch {
      return [];
    }
  }, []);

  // The sell token starts from the latest launch, only while the operator has typed nothing.
  useEffect(() => {
    let cancelled = false;
    loadHistory().then((list) => {
      const last = list.find((l) => l && l.token);
      if (!cancelled && last) setToken((cur) => cur || last.token);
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
  // The token a launch landed on becomes the sell token.
  const onToken = useCallback(
    (t) => {
      setToken((cur) => (cur === t ? cur : t));
      loadHistory();
    },
    [loadHistory]
  );

  const { dev, wallets } = data;
  const sellable = dev ? [dev, ...wallets] : wallets;
  const explorer = (health && health.explorer) || '';
  const admin = Boolean(health && health.admin);
  const me = (health && health.user) || '';
  const credential = health ? me || 'local' : '';

  return (
    <div>
      <LaunchForm
        step={step('launch', 'Launch', stateOf(false, Boolean(dev)))}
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
      />
      <LaunchResult
        step={step('result', 'Result', stateOf(false, Boolean(jobId)))}
        jobId={jobId}
        onToken={onToken}
        onGone={() => setJobId(null)}
        report={report}
      />
      <SellPanel
        step={step('sell', 'Sell', stateOf(false, isAddress(token)), { last: true })}
        token={token}
        setToken={setToken}
        wallets={sellable}
        quote={quote}
        dryRun={dryRun}
        reload={reload}
        report={report}
      />
      <RecentJobsPanel dryRun={dryRun} report={report} />
      <HistoryPanel entries={history} explorer={explorer} />
      <ActivityPanel credential={credential} admin={admin} me={me} />
    </div>
  );
}
