import { useMemo, useRef, useState } from 'react';
import units from '../../../shared/units.js';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Modal, { Fact } from './Modal.jsx';
import Address from './Address.jsx';
import LogoField from './LogoField.jsx';
import FeeRouteField, { defaultFeeRoute, feeRouteBody } from './FeeRouteField.jsx';
import PreflightPlan from './PreflightPlan.jsx';
import { showUnits } from '../lib/amounts.js';
import { formErrors, isCurrentRequest, preflightBody, rowOptions, routeSummary, slippageToBps, splitEvenly, windowLabel } from '../lib/launchForm.js';

const { parseUnits } = units;

const FIRST_BUY_CAP = 'at most 10% of supply';
const SOCIALS = [
  ['telegram', 'Telegram'],
  ['twitter', 'X'],
  ['discord', 'Discord'],
  ['website', 'Website'],
];

const initial = () => ({
  name: '',
  symbol: '',
  description: '',
  socials: { telegram: '', twitter: '', discord: '', website: '' },
  logoURI: '',
  supplyTokens: '',
  tierPct: null,
  windowSec: null,
  feeRoute: defaultFeeRoute(),
  firstBuy: '',
  buys: {},
  slippagePct: '1',
  approveAfterBuy: true,
});

// A decimal amount in the quote's units, or an error sentence. Empty is fine (zero).
function amountError(text, decimals, what) {
  const s = String(text || '').trim();
  if (!s) return null;
  try {
    parseUnits(s, decimals);
    return null;
  } catch {
    return `${what} must be a plain number with at most ${decimals} decimals.`;
  }
}

/**
 * The launch form, Preflight, the arm switch and LAUNCH + BUY. Preflight builds
 * the plan and sends nothing; the arm switch and the confirm dialog stand
 * between the plan and the one irreversible send. Any edit throws the plan away,
 * so what is armed is always exactly what was planned.
 */
export default function LaunchForm({ step, menu, quote, quotes, setQuote, wallets, dev, dryRun, live, onLaunched, report, nums = {} }) {
  const [form, setForm] = useState(initial);
  const [planned, setPlanned] = useState(null); // { planId|null, plan }
  const [armed, setArmed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState('');
  const [logoBusy, setLogoBusy] = useState(false);
  const [conflict, setConflict] = useState('');
  const [splitTotal, setSplitTotal] = useState('');

  const opts = useMemo(() => rowOptions(menu, quote.address), [menu, quote.address]);
  // A tier or window the chosen quote does not offer falls back to the first one it does.
  const tierPct = opts.tiers.includes(form.tierPct) ? form.tierPct : (opts.tiers[0] ?? null);
  const windowSec = opts.windows.includes(form.windowSec) ? form.windowSec : opts.windows.includes(0) ? 0 : (opts.windows[0] ?? 0);

  // Bumped by every edit and quote change; a Preflight answer for an older form is dropped.
  const version = useRef(0);

  const edit = (patch) => {
    version.current += 1;
    setForm((f) => ({ ...f, ...patch }));
    setPlanned(null);
    setArmed(false);
    setConflict('');
  };

  // An amount typed for one quote must never silently mean another.
  const [seenQuote, setSeenQuote] = useState(quote.address);
  if (seenQuote !== quote.address) {
    setSeenQuote(quote.address);
    version.current += 1;
    setForm((f) => ({ ...f, firstBuy: '', buys: {} }));
    setPlanned(null);
    setArmed(false);
  }

  const slippageBps = slippageToBps(form.slippagePct);
  const body = {
    name: form.name,
    symbol: form.symbol,
    description: form.description,
    socials: form.socials,
    logoURI: form.logoURI,
    supplyTokens: form.supplyTokens,
    quote: quote.address,
    tierPct,
    windowSec,
    feeRoute: feeRouteBody(form.feeRoute),
    firstBuy: String(form.firstBuy).trim() || '0',
    buys: form.buys,
    slippageBps,
    approveAfterBuy: form.approveAfterBuy,
  };

  const errors = [
    ...formErrors(body),
    ...(slippageBps === null || slippageBps > 5000 ? ['Slippage must be a percentage from 0 to 50.'] : []),
    ...[amountError(form.firstBuy, quote.decimals, 'The first buy')].filter(Boolean),
    ...wallets.map((w) => amountError(form.buys[w.id], quote.decimals, `The buy for ${w.label || w.address}`)).filter(Boolean),
    ...(tierPct === null ? ['Montra offers no enabled launch row for this quote.'] : []),
    ...(logoBusy ? ['The logo is still uploading.'] : []),
  ];

  const plan = planned && planned.plan;
  const canLaunch = Boolean(planned && planned.planId && plan && plan.ok && !(plan.errors || []).length);

  async function runPreflight() {
    setBusy('preflight');
    setConflict('');
    setArmed(false);
    const captured = version.current;
    try {
      const out = await api.preflight(preflightBody(body, wallets));
      if (isCurrentRequest(captured, version.current)) setPlanned(out);
    } catch (err) {
      if (!isCurrentRequest(captured, version.current)) return;
      // A 422 carries the whole plan: show its predictions and every error. Anything
      // else (a 401, a network failure) is only the message, which preflight does not toast.
      if (err.plan) setPlanned({ planId: null, plan: err.plan });
      else {
        setPlanned(null);
        api.notify(err.message, 'error');
      }
    } finally {
      setBusy('');
    }
  }

  async function fire() {
    setConfirm(false);
    setBusy('launch');
    setConflict('');
    try {
      const out = await api.launch(planned.planId);
      setPlanned(null);
      setArmed(false);
      onLaunched(out.job);
      report(dryRun ? 'dry-run launch started' : 'launch started');
    } catch (err) {
      // A 409 means an earlier send may still land, the plan is stale, or the run
      // mode changed. The server's sentence stays on the page.
      if (err.status === 409) {
        setConflict(err.message);
        setPlanned(null);
        setArmed(false);
      }
    } finally {
      setBusy('');
    }
  }

  const bundleTotal = wallets.reduce((sum, w) => {
    try {
      return sum + parseUnits(String(form.buys[w.id] || '0').trim() || '0', quote.decimals);
    } catch {
      return sum;
    }
  }, 0n);
  const buying = wallets.filter((w) => Number(form.buys[w.id]) > 0).length;
  const setBuy = (id, v) => edit({ buys: { ...form.buys, [id]: v } });
  const setSocial = (k, v) => edit({ socials: { ...form.socials, [k]: v } });
  const disabledWhy = !dev ? `Create the dev wallet in step ${nums.dev} first.` : errors.length ? errors[0] : '';
  const launchWhy = !canLaunch
    ? plan
      ? 'Fix the plan errors, then run Preflight again.'
      : 'Run Preflight first.'
    : !armed
      ? 'Switch Arm on to enable LAUNCH + BUY.'
      : '';
  const splitBad = !String(splitTotal).trim() || Boolean(amountError(splitTotal, quote.decimals, 'x'));

  return (
    <Step {...step}>
      <p className="lede">
        Fill in the token, run Preflight to see exactly what would happen, then arm and press LAUNCH + BUY. Preflight
        sends nothing.
      </p>

      <div className="grid">
        <label className="half">
          Name
          <input value={form.name} onChange={(e) => edit({ name: e.target.value })} />
        </label>
        <label className="half">
          Symbol
          <input value={form.symbol} onChange={(e) => edit({ symbol: e.target.value })} />
        </label>
        <label className="wide">
          Description
          <textarea rows={3} value={form.description} onChange={(e) => edit({ description: e.target.value })} />
        </label>
        {SOCIALS.map(([k, title]) => (
          <label className="half" key={k}>
            {title}
            <input placeholder="https://" value={form.socials[k]} onChange={(e) => setSocial(k, e.target.value)} />
          </label>
        ))}
        <LogoField value={form.logoURI} onChange={(uri) => edit({ logoURI: uri })} onBusy={setLogoBusy} />
      </div>

      <div className="row">
        <span className="ctl-label">Market</span>
        <label>
          Quote
          <select value={quote.address} onChange={(e) => setQuote(e.target.value)}>
            {quotes.map((q) => (
              <option key={q.address} value={q.address}>
                {q.symbol}
              </option>
            ))}
          </select>
        </label>
        <label>
          Fee tier
          <select value={tierPct ?? ''} onChange={(e) => edit({ tierPct: Number(e.target.value) })}>
            {opts.tiers.map((t) => (
              <option key={t} value={t}>
                {t}%
              </option>
            ))}
          </select>
        </label>
        <label>
          Anti-snipe window
          <select value={windowSec} onChange={(e) => edit({ windowSec: Number(e.target.value) })}>
            {opts.windows.map((w) => (
              <option key={w} value={w}>
                {windowLabel(w)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Supply (tokens)
          <input
            inputMode="numeric"
            placeholder="1,000,000,000"
            value={form.supplyTokens}
            onChange={(e) => edit({ supplyTokens: e.target.value })}
          />
        </label>
      </div>
      <p className="hint">
        Buys inside the window pay up to 99%; the wallet buys wait for it to end. Leave supply empty for the default
        1,000,000,000.
      </p>

      <FeeRouteField value={form.feeRoute} onChange={(feeRoute) => edit({ feeRoute })} />

      <div className="row">
        <label>
          Creator&apos;s first buy ({quote.symbol})
          <input
            inputMode="decimal"
            value={form.firstBuy}
            onChange={(e) => edit({ firstBuy: e.target.value })}
            placeholder="0"
          />
        </label>
        <span className="hint">{FIRST_BUY_CAP}</span>
      </div>

      <div className="wide">
        <span className="ctl-label">Wallet buys</span>
        {wallets.length === 0 ? (
          <p className="hint">
            No bundle wallets yet. Generate them in step {nums.wallets} and fund them in step {nums.fund}; a launch with no wallet buys is fine.
          </p>
        ) : (
          <>
            <div className="row">
              <input
                className="fund-input"
                inputMode="decimal"
                placeholder={`total ${quote.symbol}`}
                aria-label={`total ${quote.symbol} to split`}
                value={splitTotal}
                onChange={(e) => setSplitTotal(e.target.value)}
              />
              <button
                type="button"
                className="ghost"
                disabled={splitBad}
                onClick={() =>
                  edit({
                    buys: splitEvenly(
                      splitTotal,
                      wallets.map((w) => w.id),
                      quote.decimals
                    ),
                  })
                }
              >
                Split evenly
              </button>
            </div>
            <div className="table-scroll">
              <table className="wallet-list">
                <thead>
                  <tr>
                    <th>Wallet</th>
                    <th>Holds {quote.symbol}</th>
                    <th>Buy ({quote.symbol})</th>
                  </tr>
                </thead>
                <tbody>
                  {wallets.map((w) => (
                    <tr key={w.id}>
                      <td className="addr">
                        <Address value={w.address} />
                      </td>
                      <td>
                        <span className="bal">{showUnits(w.quote, quote.decimals)}</span>
                      </td>
                      <td>
                        <input
                          className="fund-input"
                          inputMode="decimal"
                          aria-label={`${quote.symbol} to buy with ${w.address}`}
                          value={form.buys[w.id] || ''}
                          onChange={(e) => setBuy(w.id, e.target.value)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="row">
          <label>
            Slippage (%)
            <input
              className="fund-input"
              inputMode="decimal"
              value={form.slippagePct}
              onChange={(e) => edit({ slippagePct: e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.approveAfterBuy}
              onChange={(e) => edit({ approveAfterBuy: e.target.checked })}
            />{' '}
            Approve for selling after each buy
          </label>
        </div>
      </div>

      {errors.length > 0 && (
        <ul className="hint">
          {errors.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      )}

      <div className="row">
        <Busy
          className="btn-primary"
          busy={busy === 'preflight'}
          disabled={Boolean(disabledWhy) || Boolean(busy)}
          title={disabledWhy || 'builds the plan, sends nothing'}
          onClick={runPreflight}
        >
          Preflight: sends nothing
        </Busy>
        {disabledWhy && <span className="hint">{disabledWhy}</span>}
      </div>

      {plan && <PreflightPlan plan={plan} />}

      {conflict && (
        <div className="notice danger" role="alert">
          <h3>The server refused to start the launch</h3>
          <ul>
            <li>{conflict}</li>
          </ul>
        </div>
      )}

      <div className={`arm ${live ? 'is-live' : ''}`}>
        <label className={`switch ${armed ? 'armed' : ''}`}>
          <input type="checkbox" checked={armed} disabled={!canLaunch} onChange={(e) => setArmed(e.target.checked)} />
          Arm
        </label>
        <Busy
          className={live ? 'danger' : ''}
          busy={busy === 'launch'}
          disabled={!canLaunch || !armed || Boolean(busy)}
          title={launchWhy}
          onClick={() => setConfirm(true)}
        >
          {live ? 'LAUNCH + BUY' : 'LAUNCH + BUY (dry run)'}
        </Busy>
        {launchWhy && <span className="hint">{launchWhy}</span>}
        <div className="cost">
          <b>
            {buying} wallet{buying === 1 ? '' : 's'} buying
          </b>
          first buy {String(form.firstBuy).trim() || 0} + wallets {showUnits(bundleTotal.toString(), quote.decimals)}{' '}
          {quote.symbol}
        </div>
      </div>

      <Modal
        open={confirm && Boolean(plan)}
        danger={live}
        title={live ? 'LIVE LAUNCH: this spends real funds.' : `Dry run launch of ${(plan && plan.params && plan.params.symbol) || ''}`}
        confirmLabel={live ? 'LAUNCH + BUY' : 'Launch (dry run)'}
        question={live ? 'A launch cannot be undone. Proceed?' : 'Proceed?'}
        onConfirm={fire}
        onCancel={() => setConfirm(false)}
      >
        {plan && (
          <>
            {dryRun && (
              <div className="notice">
                <h3>DRY RUN: nothing will be broadcast</h3>
              </div>
            )}
            <div className="modal-facts">
              <Fact label="Dry run">{dryRun ? 'ON' : 'OFF'}</Fact>
              <Fact label="Token">
                {plan.params && plan.params.name} ({plan.params && plan.params.symbol})
              </Fact>
              <Fact label="Row">
                {plan.quote.symbol} · {plan.row ? `${plan.row.tierPct}%` : '—'} · window{' '}
                {windowLabel(plan.window ? plan.window.seconds : 0)}
              </Fact>
              <Fact label="Fee route">
                {routeSummary(plan)}
                {plan.locksFee ? ' · locks the fee for good' : ''}
              </Fact>
              <Fact label="First buy">
                {plan.firstBuy && plan.firstBuy.amountIn !== '0'
                  ? `${showUnits(plan.firstBuy.amountIn, plan.quote.decimals)} ${plan.quote.symbol}`
                  : 'none'}
              </Fact>
              <Fact label="Wallet buys">
                {(plan.buys || []).length} wallet{(plan.buys || []).length === 1 ? '' : 's'}
              </Fact>
              <Fact label="Team share">
                {plan.teamPct !== null && plan.teamPct !== undefined ? (
                  <b>{plan.teamPct}% of supply</b>
                ) : (
                  'computed after the launch'
                )}
              </Fact>
            </div>
            {plan.locksFee && <p className="modal-warn">Locks the fee for good: the fee route can never be changed.</p>}
            {!dryRun && <p>This sends real funds from the dev wallet.</p>}
          </>
        )}
      </Modal>
    </Step>
  );
}
