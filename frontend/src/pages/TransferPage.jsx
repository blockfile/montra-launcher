import { useCallback, useEffect, useMemo, useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
// App imports this page, so HYPE is only read inside the component (never at
// module load), after both modules have finished evaluating.
import { HYPE } from '../App.jsx';
import DevWalletPanel from '../components/DevWalletPanel.jsx';
import WalletsPanel from '../components/WalletsPanel.jsx';
import FundPanel from '../components/FundPanel.jsx';
import SweepPanel from '../components/SweepPanel.jsx';
import RecentJobsPanel from '../components/RecentJobsPanel.jsx';

const { isAddress } = units;
const NUMS = { dev: 1, wallets: 2, fund: 3, sweep: 4 };

// The readout is the toast: strings only, and a failure was already announced
// by the api client, so an "ERROR:" line is not announced a second time.
function report(message) {
  if (typeof message === 'string' && message && !message.startsWith('ERROR')) api.notify(message, 'ok');
}

const stateOf = (done, ready) => (done ? 'done' : ready ? 'now' : 'later');
const step = (key, title, state) => ({ n: NUMS[key], id: `transfer-${key}`, title, state, last: key === 'sweep' });

export default function TransferPage({ health, menu, quote: quoteAddress, setQuote, dryRun }) {
  const [data, setData] = useState({ dev: null, wallets: [] });
  const [loaded, setLoaded] = useState(false);
  const [token, setToken] = useState('');
  const [tokenSymbol, setTokenSymbol] = useState('');

  const native = useMemo(() => ({ address: HYPE, symbol: 'HYPE', decimals: 18, native: true }), []);
  const quotes = (menu && menu.quotes) || [native];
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

  // The token box starts from the latest launch, so a sweep of what was just
  // launched needs no copy and paste. Only when the operator has typed nothing.
  useEffect(() => {
    let cancelled = false;
    api
      .launches()
      .then(({ launches }) => {
        const last = (launches || []).find((l) => l && l.token);
        if (cancelled || !last) return;
        setToken((cur) => cur || last.token);
        setTokenSymbol((cur) => cur || (last.params && last.params.symbol) || '');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const onToken = (value) => {
    setToken(value);
    setTokenSymbol('');
  };

  const { dev, wallets } = data;
  const all = dev ? [dev, ...wallets] : wallets;
  const maxWallets = (health && health.maxWallets) || 25;
  const explorer = (health && health.explorer) || '';
  const fundable = Boolean(dev) && wallets.length > 0;

  return (
    <div>
      <div className="row">
        <span className="ctl-label">Quote</span>
        <select value={quote.address} onChange={(e) => setQuote(e.target.value)} title="the asset the launch is priced in">
          {quotes.map((q) => (
            <option key={q.address} value={q.address}>
              {q.symbol}
            </option>
          ))}
        </select>
        <span className="hint">
          {quote.native
            ? 'HYPE is the gas token and the default quote'
            : `${quote.symbol} is an ERC-20 quote: funding sends HYPE for gas and ${quote.symbol} for the buy`}
        </span>
      </div>

      <DevWalletPanel
        step={step('dev', 'Dev wallet', stateOf(Boolean(dev), true))}
        dev={dev}
        wallets={all}
        quote={quote}
        explorer={explorer}
        reload={reload}
        report={report}
      />
      <WalletsPanel
        step={step('wallets', 'Bundle wallets', stateOf(wallets.length > 0, Boolean(dev)))}
        wallets={wallets}
        allWallets={all}
        quote={quote}
        token={token}
        setToken={onToken}
        tokenSymbol={tokenSymbol}
        maxWallets={maxWallets}
        reload={reload}
        report={report}
        nums={NUMS}
      />
      <FundPanel
        step={step('fund', 'Fund the wallets', stateOf(false, fundable))}
        dev={dev}
        wallets={wallets}
        quote={quote}
        dryRun={dryRun}
        reload={reload}
        report={report}
        nums={NUMS}
      />
      <SweepPanel
        step={step('sweep', 'Sweep back', stateOf(false, fundable))}
        wallets={wallets}
        quote={quote}
        token={token}
        tokenSymbol={tokenSymbol}
        dryRun={dryRun}
        reload={reload}
        report={report}
      />
      <RecentJobsPanel dryRun={dryRun} report={report} />
      {!loaded && <p className="hint">loading wallets…</p>}
    </div>
  );
}
