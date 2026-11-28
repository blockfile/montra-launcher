import { useState } from 'react';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Address from './Address.jsx';
import { showUnits, isPositive } from '../lib/amounts.js';
import { sumBalances, describeTotal } from '../lib/balanceTotals.js';

/**
 * What every wallet holds, read-only, for the Transfer view.
 *
 * Fund and sweep sit below it; this is the table you check them against, without
 * the generate / import / delete controls of the two wallet panels. The only
 * action is a refresh. Totals are added in base units and formatted once.
 */
export default function BalancesPanel({ dev, wallets, quote, explorer, reload, nums = {} }) {
  const [busy, setBusy] = useState(false);
  const erc20 = quote && !quote.native;
  const rows = dev ? [{ ...dev, id: 'dev', isDev: true }, ...wallets] : wallets;
  const hype = sumBalances(rows, 'hype');
  const q = erc20 ? sumBalances(rows, 'quote') : null;

  async function refresh() {
    setBusy(true);
    try {
      await reload();
    } catch {
      // The api client already announced the failure.
    } finally {
      setBusy(false);
    }
  }

  const cell = (value, decimals) => (
    <td className="num">
      <span className={`bal ${isPositive(value) ? '' : 'zero'}`}>{showUnits(value, decimals)}</span>
    </td>
  );
  // A total missing some balances is marked on the figure itself, with its count.
  const totalCell = (sum, decimals) => {
    const t = describeTotal(sum, decimals);
    return (
      <td className="num">
        <span className={`bal${t.partial ? ' partial' : ''}`}>{t.figure}</span>
        {t.partial && <span className="bal-unread"> {t.note}</span>}
      </td>
    );
  };

  return (
    <Step n={null} label="Transfer" id="balances" title="Balances" state="now">
      <div className="row">
        <Busy busy={busy} className="quiet" onClick={refresh}>
          Refresh
        </Busy>
      </div>
      {rows.length === 0 ? (
        <p className="hint">
          No wallets yet. Create the dev wallet and the bundle wallets on the Launch tab, steps {nums.dev} and{' '}
          {nums.wallets}.
        </p>
      ) : (
        <div className="table-scroll">
          <table className="wallet-list">
            <thead>
              <tr>
                <th>Address</th>
                <th className="num">HYPE</th>
                {erc20 && <th className="num">{quote.symbol}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id || w.address}>
                  <td className="addr">
                    <Address value={w.address} href={explorer ? `${explorer}/address/${w.address}` : undefined} />
                    {w.isDev && <span className="hint"> dev wallet</span>}
                  </td>
                  {cell(w.hype, 18)}
                  {erc20 && cell(w.quote, quote.decimals)}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                {totalCell(hype, 18)}
                {erc20 && totalCell(q, quote.decimals)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Step>
  );
}
