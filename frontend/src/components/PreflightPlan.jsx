import units from '../../../shared/units.js';
import Address from './Address.jsx';
import { showUnits } from '../lib/amounts.js';
import { routeSummary, windowLabel } from '../lib/launchForm.js';

const { formatUnits } = units;

const pct = (n) => (n === null || n === undefined ? '—' : `${n}%`);

function eta(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  return seconds >= 90 ? `about ${Math.round(seconds / 60)} min` : `about ${seconds} s`;
}

/**
 * What Preflight found, before anything is sent: the token it would create, the
 * row, every buy with what it would receive, the team's share, the cost, and
 * the warnings and errors.
 */
export default function PreflightPlan({ plan }) {
  if (!plan) return null;
  const q = plan.quote || { symbol: 'HYPE', decimals: 18 };
  const row = plan.row;
  const amt = (wei) => showUnits(wei, q.decimals);
  const fb = plan.firstBuy;
  const buys = plan.buys || [];
  const errors = plan.errors || [];
  const warnings = plan.warnings || [];
  const teamKnown = plan.teamPct !== null && plan.teamPct !== undefined;

  return (
    <div className="plan-view">
      <div className="modal-facts">
        <div className="modal-fact">
          <span>Predicted token</span>
          <b className="addr">{plan.predicted && plan.predicted.token ? <Address value={plan.predicted.token} full /> : '—'}</b>
        </div>
        <div className="modal-fact">
          <span>Row</span>
          <b>
            {q.symbol} · {row ? `${row.tierPct}%` : '—'} · window {windowLabel(plan.window ? plan.window.seconds : 0)}
          </b>
        </div>
        <div className="modal-fact">
          <span>Fee route</span>
          <b>
            {routeSummary(plan)}
            {plan.locksFee ? ' · locks the fee for good' : ''}
          </b>
        </div>
        <div className="modal-fact">
          <span>First buy</span>
          <b>
            {fb && fb.amountIn !== '0' ? (
              <>
                {amt(fb.amountIn)} {q.symbol} →{' '}
                {fb.expectedOut === null ? 'priced at send time' : `${showUnits(fb.expectedOut, 18)} tokens`} (
                {pct(fb.pctOfSupply)} of supply)
              </>
            ) : (
              'none'
            )}
          </b>
        </div>
      </div>

      {buys.length > 0 && (
        <div className="table-scroll">
          <table className="wallet-list">
            <thead>
              <tr>
                <th>Wallet</th>
                <th>Buys</th>
                <th>Receives</th>
                <th>Of supply</th>
              </tr>
            </thead>
            <tbody>
              {buys.map((b) => (
                <tr key={b.walletId}>
                  <td className="addr">
                    <Address value={b.address} />
                  </td>
                  <td>
                    <span className="bal">{amt(b.amountIn)}</span> {q.symbol}
                  </td>
                  <td>
                    {b.expectedOut === null ? (
                      'priced at send time'
                    ) : (
                      <>
                        <span className="bal">{showUnits(b.expectedOut, 18)}</span> tokens
                      </>
                    )}
                    {b.estimate && b.expectedOut !== null ? <span className="hint"> · estimate</span> : null}
                  </td>
                  <td>
                    <span className="bal">{b.pctOfSupply === null ? '—' : pct(b.pctOfSupply)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="job-total">
        Team share of supply:{' '}
        {teamKnown ? <b className="tally">{pct(plan.teamPct)}</b> : <span>computed after the launch</span>}
      </p>
      <p className="hint">
        Cost: up to{' '}
        {plan.cost && plan.cost.hype !== null && plan.cost.hype !== undefined ? (
          <b>{formatUnits(plan.cost.hype, 18, 6)} HYPE</b>
        ) : (
          <span>an amount that is not known yet</span>
        )}
        {plan.cost && plan.cost.quote && plan.cost.quote !== '0' ? (
          <>
            {' '}
            and <b>{formatUnits(plan.cost.quote, q.decimals, 6)} {q.symbol}</b>
          </>
        ) : null}{' '}
        including gas · time {eta(plan.etaSeconds)}
      </p>

      {warnings.length > 0 && (
        <div className="notice warn" role="status">
          <h3>Warnings</h3>
          <ul>
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {errors.length > 0 && (
        <div className="notice danger" role="alert">
          <h3>Cannot launch yet</h3>
          <ul>
            {errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
