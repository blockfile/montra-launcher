import { useState } from 'react';
import { notify } from '../api.js';
import Step from '../components/Step.jsx';
import { Busy } from '../components/Section.jsx';
import Address from '../components/Address.jsx';
import Modal, { Fact } from '../components/Modal.jsx';
import { showUnits, isPositive } from '../lib/amounts.js';
import * as season from './api.js';
import SeasonBackupControls from './SeasonBackupControls.jsx';
import { clock, plural } from './time.js';
import { DEFAULT_SEEDS_PER_FUNDER, dealRoundRobin, splitCeilingWei, splitName, splitParams, splitSizing } from './splitPlan.js';

const MAX_GENERATE = 5000;
const MAX_IMPORT = 200;

/**
 * Step 1: the funding wallets.
 *
 * A funding wallet pays for a campaign and does nothing else. One wallet runs one
 * campaign at a time (two would collide on its nonce), so running campaigns side by
 * side takes a funding wallet each.
 *
 * A super-main is a funding wallet the operator flagged as the top tier: it fills the
 * other funding wallets through a split, and it is where the sweep in step 5 ends. The
 * flag changes no key and no role; it only decides which group a wallet is drawn in
 * and what the split and the sweep offer.
 */
export default function FundingPanel({ step, funders, seeds, planDefaults, planLimits, dryRun, explorer, reload, reloadCampaigns, report }) {
  const [busy, setBusy] = useState('');
  const [genCount, setGenCount] = useState(1);
  const [showImport, setShowImport] = useState(false);
  const [keys, setKeys] = useState('');
  const [showSplit, setShowSplit] = useState(false);
  const [source, setSource] = useState('');
  const [seedsPer, setSeedsPer] = useState(DEFAULT_SEEDS_PER_FUNDER);
  const [seedMax, setSeedMax] = useState('');
  // Which funding wallets a split pays, as overrides over the default (the idle ones),
  // so generating more wallets never resets a choice already made.
  const [pick, setPick] = useState({});
  const [split, setSplit] = useState(null);
  const [confirm, setConfirm] = useState(null); // 'split' | 'divide'
  const [divided, setDivided] = useState(null);
  const [ticked, setTicked] = useState([]);
  const [deleting, setDeleting] = useState(null);
  const [outcome, setOutcome] = useState(null);

  async function act(what, fn) {
    setBusy(what);
    try {
      const said = await fn();
      if (said) report(said);
      await reload();
    } catch {
      // A refused request was already announced by the api client.
    } finally {
      setBusy('');
    }
  }

  const superMains = funders.filter((w) => w.isSuperMain);
  const plain = funders.filter((w) => !w.isSuperMain);
  const tickedWallets = funders.filter((w) => ticked.includes(w.id));
  const unread = funders.filter((w) => w.hype === null || w.hype === undefined).length;
  const totalHype = funders.reduce((sum, w) => sum + BigInt(w.hype || 0), 0n);
  const link = (address) => (explorer ? `${explorer}/address/${address}` : '');
  const short = (address) => `${address.slice(0, 10)}…`;

  const toggleTick = (id) => setTicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const toggleSuperMain = (w) =>
    act(`super:${w.id}`, async () => {
      if (w.isSuperMain) await season.clearSuperMain([w.id]);
      else await season.markSuperMain([w.id]);
      return w.isSuperMain ? `${w.address} is an ordinary funding wallet again` : `${w.address} is now a super-main`;
    });

  // One request per wallet, carrying on past refusals: the server refuses a wallet a live
  // campaign still needs, and that refusal belongs to one wallet, not to the batch.
  async function runDeletes(list) {
    setBusy('delete');
    setOutcome(null);
    const results = [];
    for (const w of list) {
      try {
        await season.removeWallet(w.id, { quiet: true });
        results.push({ id: w.id, address: w.address, ok: true });
      } catch (err) {
        results.push({ id: w.id, address: w.address, ok: false, error: err.message });
      }
    }
    setTicked([]);
    setOutcome(results);
    const failed = results.filter((r) => !r.ok).length;
    report(`${plural(results.length - failed, 'funding wallet')} archived${failed ? `, ${failed} refused` : ''}`);
    await reload().catch(() => {});
    setBusy('');
  }

  // ── the split ──────────────────────────────────────────────────────────────────────────
  const sourceOptions = superMains.length > 0 ? superMains : funders;
  const sourceWallet = funders.find((w) => w.id === source) || null;
  // A split pays the ordinary funding wallets, never a super-main, and never its own source.
  const eligible = plain.filter((w) => w.id !== source);
  const isPicked = (w) => (w.id in pick ? pick[w.id] : !w.inCampaign);
  const targets = eligible.filter(isPicked);
  const unprotected = targets.filter((w) => !w.backedUp);
  const sizing = splitSizing({ seedsPer, seedMax, fallbackMax: (planDefaults && planDefaults.amountMax) || '0.15' });
  const perSplitMax = planLimits && planLimits.perDay ? planLimits.perDay[1] : 200;
  const ceiling = BigInt(splitCeilingWei(targets.length, sizing));
  const mayRunDry = sourceWallet && sourceWallet.hype !== null && sourceWallet.hype !== undefined && BigInt(sourceWallet.hype) < ceiling;
  const groups = dealRoundRobin(targets, superMains);

  const resetSplit = () => setSplit(null);
  const togglePick = (w) => {
    setPick((p) => ({ ...p, [w.id]: !isPicked(w) }));
    resetSplit();
  };
  const setAllPicks = (value) => {
    setPick(Object.fromEntries(eligible.map((w) => [w.id, value])));
    resetSplit();
  };

  const previewSplit = () =>
    act('split-preview', async () => {
      const out = await season.preview({ kind: 'split', funderId: source, walletIds: targets.map((w) => w.id), params: splitParams(targets.length, sizing) });
      if (!out.feasible || !out.feasible.ok) {
        notify((out.feasible && out.feasible.reason) || 'this split does not fit', 'error');
        return '';
      }
      setSplit(out);
      return `split preview: ${plural(out.count, 'transfer')}, ${showUnits(out.totalWei)} HYPE to the funding wallets`;
    });

  const startSplit = () =>
    act('split-start', async () => {
      // The seed and params the preview returned, sent back so the server regenerates the same plan.
      await season.start({ kind: 'split', name: splitName('split'), funderId: source, walletIds: split.walletIds, seed: split.seed, params: split.params });
      setSplit(null);
      setShowSplit(false);
      await reloadCampaigns();
      return dryRun ? 'dry-run split started: it funds nothing' : 'split started: watch it in step 4';
    });

  // One split per super-main, each paying its own round-robin share. A super-main that is
  // short, or whose share does not fit, is skipped and named; the others still start.
  const divide = () =>
    act('divide', async () => {
      const now = new Date();
      const started = [];
      const failed = [];
      for (const [i, g] of groups.entries()) {
        if (!g.targets.length) continue;
        const params = splitParams(g.targets.length, sizing);
        try {
          const out = await season.preview({ kind: 'split', funderId: g.source.id, walletIds: g.targets.map((w) => w.id), params }, { quiet: true });
          if (!out.feasible || !out.feasible.ok) throw new Error((out.feasible && out.feasible.reason) || 'the plan does not fit');
          await season.start(
            { kind: 'split', name: splitName('divide', now, i + 1), funderId: g.source.id, walletIds: out.walletIds, seed: out.seed, params: out.params },
            { quiet: true }
          );
          started.push({ address: g.source.address, count: g.targets.length });
        } catch (err) {
          failed.push({ address: g.source.address, count: g.targets.length, error: err.message });
        }
      }
      setDivided({ started, failed });
      setSplit(null);
      await reloadCampaigns();
      if (!started.length) {
        notify(`no split could start: ${failed[0] ? failed[0].error : 'nothing to pay'}`, 'error');
        return '';
      }
      return `${plural(started.length, 'split')} started, one per super-main${failed.length ? `; ${failed.length} could not start` : ''}`;
    });

  const stateOf = (w) => (
    <span className="row">
      {w.inCampaign ? (
        <span className="fund-state is-wait" title={`campaign ${w.inCampaign.name}`}>
          in campaign: {w.inCampaign.name} · {w.inCampaign.status}
        </span>
      ) : (
        <span className="fund-state">free</span>
      )}
      {w.isSplitSource && (
        <span className="fund-state" title="this wallet has paid a split">
          split source
        </span>
      )}
      <span className={`fund-state ${w.backedUp ? 'is-in' : 'is-part'}`}>{w.backedUp ? 'backed up' : 'no backup'}</span>
    </span>
  );

  const walletTable = (rows, emptyHint) => {
    const ids = rows.map((w) => w.id);
    const allTicked = rows.length > 0 && ids.every((id) => ticked.includes(id));
    // Select-all is per group, so ticking every super-main never pulls the others into the same delete.
    const toggleAll = () => setTicked((prev) => (allTicked ? prev.filter((id) => !ids.includes(id)) : [...new Set([...prev, ...ids])]));
    return (
      <div className="table-scroll scroll-y" style={{ maxHeight: 340, overflowY: 'auto' }}>
        <table className="wallet-list">
          <thead>
            <tr>
              <th>
                <input type="checkbox" checked={allTicked} disabled={!rows.length} title="select every wallet in this group" onChange={toggleAll} />
              </th>
              <th>Address</th>
              <th>HYPE</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="hint">
                  {emptyHint}
                </td>
              </tr>
            )}
            {rows.map((w) => (
              <tr key={w.id}>
                <td>
                  <input type="checkbox" checked={ticked.includes(w.id)} aria-label={`select ${w.address}`} onChange={() => toggleTick(w.id)} />
                </td>
                <td className="addr">
                  <Address value={w.address} plain href={link(w.address)} />
                </td>
                <td>
                  {w.hype === null || w.hype === undefined ? (
                    <span className="hint">not read</span>
                  ) : (
                    <span className={`bal ${isPositive(w.hype) ? '' : 'zero'}`}>{showUnits(w.hype)}</span>
                  )}
                </td>
                <td>{stateOf(w)}</td>
                <td>
                  <span className="row">
                    <button
                      type="button"
                      className="link"
                      disabled={Boolean(busy)}
                      title={w.isSuperMain ? 'return this wallet to the ordinary funding wallets' : 'flag this wallet as a super-main'}
                      onClick={() => toggleSuperMain(w)}
                    >
                      {w.isSuperMain ? 'clear super-main' : 'make super-main'}
                    </button>
                    <button
                      type="button"
                      className="link"
                      disabled={busy === 'delete'}
                      title="delete this funding wallet"
                      aria-label={`delete ${w.address}`}
                      onClick={() => setDeleting([w])}
                    >
                      ×
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const genN = Math.min(MAX_GENERATE, Math.max(1, Math.round(Number(genCount) || 1)));
  const pending = deleting || [];
  const pendingFunded = pending.filter((w) => isPositive(w.hype));
  const pendingHype = pending.reduce((s, w) => s + BigInt(w.hype || 0), 0n);
  const pendingUnread = pending.filter((w) => w.hype === null || w.hype === undefined).length;

  return (
    <Step {...step}>
      <p className="lede">
        A funding wallet pays for a campaign and nothing else. Send it HYPE from outside this console: every seed wallet a
        campaign funds is paid through Relay on its behalf. One funding wallet runs one campaign at a time.
      </p>

      <div className="stats">
        <div className="stat">
          <span>Funding wallets</span>
          <b>{funders.length}</b>
          <span className="stat-of">{plural(superMains.length, 'super-main')}</span>
        </div>
        <div className="stat">
          <span>HYPE held</span>
          <b>{unread ? '—' : showUnits(totalHype.toString())}</b>
          {unread > 0 && <span className="stat-of">{plural(unread, 'balance')} not read</span>}
        </div>
        <div className="stat">
          <span>In a campaign</span>
          <b>
            {funders.filter((w) => w.inCampaign).length} <span className="stat-of">of {funders.length}</span>
          </b>
        </div>
      </div>

      <div className="row">
        <span className="ctl-label">Create</span>
        <Busy
          className="btn-primary"
          busy={busy === 'generate'}
          onClick={() =>
            act('generate', async () => {
              const out = await season.generate(genN, 'funder');
              return `${plural(out.wallets.length, 'funding wallet')} generated`;
            })
          }
        >
          Generate funding wallets
        </Busy>
        <input type="number" min="1" max={MAX_GENERATE} value={genCount} title="how many" onChange={(e) => setGenCount(e.target.value)} />
        <button type="button" className="ghost" onClick={() => setShowImport((v) => !v)}>
          Import funding keys
        </button>
        <button type="button" className="ghost" onClick={() => setShowSplit((v) => !v)}>
          Split to other funding wallets
        </button>
      </div>

      <div className="row">
        <span className="ctl-label">Utility</span>
        <Busy busy={busy === 'reload'} className="quiet" onClick={() => act('reload', async () => 'balances refreshed')}>
          Refresh balances
        </Busy>
        <SeasonBackupControls funders={funders} seeds={seeds} report={report} reload={reload} label="Export all Season keys" />
        <SeasonBackupControls fundersOnly funders={funders} seeds={seeds} report={report} reload={reload} label="Export funding wallets" />
        {tickedWallets.length > 0 && (
          <SeasonBackupControls
            funders={funders}
            seeds={seeds}
            report={report}
            reload={reload}
            exportIds={tickedWallets.map((w) => w.id)}
            selectionNoun="funding"
            offerFunders={false}
            label={`Export ${tickedWallets.length} selected`}
          />
        )}
      </div>

      {showImport && (
        <div className="notice">
          <h3>Import funding wallets</h3>
          <ul>
            <li>Funding wallets only. Seed wallets are generated here and cannot be imported: a key that was used before is not fresh.</li>
            <li>
              Whatever an imported wallet has already done comes with it. Relay hides which seed wallet a funding wallet paid
              on chain; it does not hide where the funding wallet has been.
            </li>
          </ul>
          <div className="row">
            <textarea
              rows="3"
              className="keys-field"
              placeholder="funding wallet private keys, one per line"
              value={keys}
              onChange={(e) => setKeys(e.target.value)}
            />
            <Busy
              className="btn-primary"
              busy={busy === 'import'}
              disabled={!keys.trim()}
              onClick={() =>
                act('import', async () => {
                  const list = keys.split('\n').map((k) => k.trim()).filter(Boolean);
                  if (list.length > MAX_IMPORT) {
                    notify(`at most ${MAX_IMPORT} keys in one import; this is ${list.length}`, 'error');
                    return '';
                  }
                  const out = await season.importFunders(list);
                  // Cleared on success only: a failed paste that wiped the box would cost the keys again.
                  setKeys('');
                  setShowImport(false);
                  return `${plural(out.wallets.length, 'funding wallet')} imported`;
                })
              }
            >
              Import
            </Busy>
            <button type="button" className="quiet" onClick={() => setShowImport(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      {showSplit && (
        <div className="notice">
          <h3>Split: one funding wallet pays the others through Relay</h3>
          {funders.length < 2 ? (
            <ul>
              <li>A split needs at least two funding wallets: one to pay and one to be paid. Generate another first.</li>
            </ul>
          ) : (
            <>
              <ul>
                <li>
                  A split is a one-day campaign: every funding wallet picked below is paid a random amount, 4 to 8 minutes
                  apart, starting at once. A Relay solver pays each of them, so on chain nothing connects them to the
                  source. Relay's own public record still lists who paid whom.
                </li>
                <li>
                  The amount is sized on the worst case: each funding wallet receives enough for every seed wallet it will
                  feed to draw the top of the range, plus 0.001 HYPE a seed for Relay's fee and gas. What is left over
                  stays in the funding wallet.
                </li>
              </ul>

              <div className="row">
                <label>
                  From
                  <select
                    value={sourceWallet ? source : ''}
                    onChange={(e) => {
                      setSource(e.target.value);
                      resetSplit();
                    }}
                  >
                    <option value="">choose the paying wallet</option>
                    {sourceOptions.map((w) => (
                      <option key={w.id} value={w.id}>
                        {short(w.address)} · {w.hype === null || w.hype === undefined ? 'balance not read' : `${showUnits(w.hype, 18, 4)} HYPE`}
                        {w.isSuperMain ? ' · super-main' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Seed wallets each funder will feed
                  <input
                    type="number"
                    min="1"
                    max="200"
                    value={seedsPer}
                    onChange={(e) => {
                      setSeedsPer(e.target.value);
                      resetSplit();
                    }}
                  />
                </label>
                <label>
                  Max HYPE per seed
                  <input
                    inputMode="decimal"
                    placeholder={(planDefaults && planDefaults.amountMax) || '0.15'}
                    value={seedMax}
                    onChange={(e) => {
                      setSeedMax(e.target.value.trim());
                      resetSplit();
                    }}
                  />
                </label>
              </div>
              <p className="hint">
                Each funding wallet receives {sizing.amountMin} to {sizing.amountMax} HYPE: {plural(sizing.seeds, 'seed wallet')} at up to{' '}
                {sizing.seedMax} HYPE each{sizing.usedFallback ? " (the plan's default maximum)" : ''}. Set the maximum to what step 3
                will use.
              </p>

              {eligible.length > 0 ? (
                <>
                  <div className="row">
                    <span className="hint">
                      Funding wallets to pay: <b>{targets.length}</b> of {eligible.length} picked. Idle wallets are picked by default.
                    </span>
                    <button type="button" className="link" onClick={() => setAllPicks(true)}>
                      all
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setPick({});
                        resetSplit();
                      }}
                    >
                      idle only
                    </button>
                    <button type="button" className="link" onClick={() => setAllPicks(false)}>
                      none
                    </button>
                  </div>
                  <div className="table-scroll scroll-y" style={{ maxHeight: 220, overflowY: 'auto' }}>
                    <table className="wallet-list">
                      <thead>
                        <tr>
                          <th />
                          <th>Funding wallet</th>
                          <th>HYPE</th>
                          <th>State</th>
                        </tr>
                      </thead>
                      <tbody>
                        {eligible.map((w) => (
                          <tr key={w.id}>
                            <td>
                              <input type="checkbox" checked={isPicked(w)} aria-label={`pay ${w.address}`} onChange={() => togglePick(w)} />
                            </td>
                            <td className="addr">
                              <Address value={w.address} plain href={link(w.address)} />
                            </td>
                            <td>
                              {w.hype === null || w.hype === undefined ? <span className="hint">not read</span> : <span className="bal">{showUnits(w.hype)}</span>}
                            </td>
                            <td>{stateOf(w)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="hint">
                  There is no ordinary funding wallet to pay. A split never pays a super-main: generate funding wallets, or
                  clear a super-main flag.
                </p>
              )}

              {unprotected.length > 0 && (
                <div className="notice warn">
                  <h3>
                    {unprotected.length} of the {targets.length} picked have no key backup
                  </h3>
                  <ul>
                    <li>
                      A split is refused until every wallet it pays has been exported. Use "Export funding wallets" above
                      first; the export is what records the backup.
                    </li>
                  </ul>
                </div>
              )}
              {targets.length > perSplitMax && (
                <p className="hint">
                  One split pays at most {perSplitMax} funding wallets; {targets.length} are picked. Untick some, or divide
                  across super-mains.
                </p>
              )}
              {source && mayRunDry && targets.length > 0 && (
                <p className="hint">
                  This split can cost up to about <b>{showUnits(ceiling.toString())}</b> HYPE and the paying wallet holds{' '}
                  <b>{showUnits(sourceWallet.hype)}</b>. The server checks the real plan before it starts and refuses one that
                  would run dry.
                </p>
              )}

              {split && (
                <div className="stats">
                  <div className="stat">
                    <span>Transfers</span>
                    <b>{split.count}</b>
                  </div>
                  <div className="stat">
                    <span>To the funding wallets</span>
                    <b>{showUnits(split.totalWei)}</b>
                  </div>
                  <div className="stat">
                    <span>Cost to the source</span>
                    <b>{split.cost ? showUnits(split.cost.totalWei) : '—'}</b>
                    {split.cost && (
                      <span className="stat-of">
                        {showUnits(split.cost.feesWei)} Relay fees, {showUnits(split.cost.gasWei)} gas
                      </span>
                    )}
                  </div>
                  <div className="stat">
                    <span>First to last</span>
                    <b>{clock(split.firstDueAt) || '—'}</b>
                    <span className="stat-of">until {clock(split.lastDueAt) || '—'}</span>
                  </div>
                </div>
              )}

              <div className="row">
                <Busy className="btn-primary" busy={busy === 'split-preview'} disabled={!sourceWallet || targets.length === 0 || Boolean(busy)} onClick={previewSplit}>
                  Preview split
                </Busy>
                <Busy className="ghost" busy={busy === 'split-start'} disabled={!split || Boolean(busy)} onClick={() => setConfirm('split')}>
                  Start split
                </Busy>
                {superMains.length >= 2 && (
                  <Busy className="ghost" busy={busy === 'divide'} disabled={targets.length < superMains.length || Boolean(busy)} onClick={() => setConfirm('divide')}>
                    Divide across {superMains.length} super-mains
                  </Busy>
                )}
                <button type="button" className="quiet" onClick={() => setShowSplit(false)}>
                  Close
                </button>
                {!split && sourceWallet && targets.length > 0 && <span className="hint">preview first: the plan you see is the plan that starts</span>}
              </div>
              {superMains.length >= 2 && (
                <p className="hint">
                  Divide deals the {plural(targets.length, 'picked funding wallet')} round-robin across the {superMains.length} super-mains (about{' '}
                  {Math.ceil(targets.length / superMains.length)} each) and starts one split from every super-main, ignoring
                  the From wallet. A super-main that is short is skipped and named; the others still start.
                </p>
              )}

              {divided && (
                <div className={`notice ${divided.failed.length ? 'danger' : ''}`}>
                  <h3>
                    {plural(divided.started.length, 'split')} started
                    {divided.failed.length ? ` · ${divided.failed.length} could not start` : ''}
                  </h3>
                  <ul>
                    {divided.started.map((s) => (
                      <li key={s.address}>
                        {s.address}: paying {plural(s.count, 'funding wallet')}
                      </li>
                    ))}
                    {divided.failed.map((f) => (
                      <li key={f.address}>
                        {f.address}: {f.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tickedWallets.length > 0 && (
        <div className="row">
          <span className="hint">{tickedWallets.length} selected</span>
          <button type="button" className="link" onClick={() => setTicked([])}>
            clear selection
          </button>
          <Busy busy={busy === 'delete'} className="danger" onClick={() => setDeleting(tickedWallets)}>
            Delete {plural(tickedWallets.length, 'wallet')}
          </Busy>
        </div>
      )}

      {funders.length === 0 ? (
        <p className="hint">No funding wallet yet. Generate one above, then send it HYPE: a campaign is checked against its whole cost before it starts.</p>
      ) : superMains.length > 0 ? (
        <>
          <div className="seed-group-head" style={{ marginTop: 12 }}>
            <b>Super-mains</b>
            <span className="hint">{plural(superMains.length, 'wallet')} · they pay splits and receive the sweep in step 5</span>
          </div>
          {walletTable(superMains, 'No super-main.')}
          <div className="seed-group-head" style={{ marginTop: 12 }}>
            <b>Funding wallets</b>
            <span className="hint">{plural(plain.length, 'wallet')} · each pays one campaign at a time</span>
          </div>
          {walletTable(plain, 'Every funding wallet is a super-main. Generate more to have wallets a split can pay.')}
        </>
      ) : (
        walletTable(funders, 'No funding wallets yet.')
      )}

      {outcome && (
        <div className={`notice ${outcome.some((r) => !r.ok) ? 'danger' : ''}`}>
          <h3>
            {outcome.filter((r) => r.ok).length} of {outcome.length} archived
            {outcome.some((r) => !r.ok) ? ` · ${outcome.filter((r) => !r.ok).length} refused` : ''}
          </h3>
          <ul>
            {outcome.every((r) => r.ok) && (
              <li>
                Out of the keystore; the keys are in the archive on the server. <code>npm run archive:restore</code> there is
                the way back.
              </li>
            )}
            {outcome
              .filter((r) => !r.ok)
              .map((r) => (
                <li key={r.id}>
                  {r.address}: {r.error}
                </li>
              ))}
          </ul>
        </div>
      )}

      <Modal
        open={pending.length > 0}
        danger
        title={pending.length === 1 ? 'Delete this funding wallet?' : `Delete ${pending.length} funding wallets?`}
        question={null}
        confirmLabel={`Delete ${plural(pending.length, 'wallet')}`}
        onConfirm={() => {
          const list = pending;
          setDeleting(null);
          if (list.length) runDeletes(list);
        }}
        onCancel={() => setDeleting(null)}
      >
        <div className="modal-facts">
          {pending.length === 1 ? (
            <>
              <Fact label="Address" mono>
                {pending[0].address}
              </Fact>
              <Fact label="HYPE">{pending[0].hype === null || pending[0].hype === undefined ? 'not read' : showUnits(pending[0].hype)}</Fact>
              <Fact label="Key backup">{pending[0].backedUp ? 'on record' : 'none on record'}</Fact>
            </>
          ) : (
            <>
              <Fact label="Wallets">{pending.length} funding wallets</Fact>
              <Fact label="Total HYPE">{pendingUnread ? `at least ${showUnits(pendingHype.toString())}` : showUnits(pendingHype.toString())}</Fact>
              <Fact label="Holding funds">
                {pendingFunded.length} of {pending.length}
                {pendingUnread ? `, ${pendingUnread} not read` : ''}
              </Fact>
              <Fact label="Without a key backup">{pending.filter((w) => !w.backedUp).length}</Fact>
            </>
          )}
        </div>
        <p>
          The key is <b>archived, not destroyed</b>: the wallet leaves the keystore and its key moves to the encrypted archive
          beside it. Restoring is <code>npm run archive:restore</code> on the server. A wallet a live campaign still needs is
          refused and left alone.
        </p>
        {(pendingFunded.length > 0 || pendingUnread > 0) && (
          <div className="notice danger">
            <h3>{pendingFunded.length > 0 ? `${plural(pendingFunded.length, 'wallet')} still hold HYPE` : 'Some balances were not read'}</h3>
            <ul>
              <li>
                Deleting does not move the HYPE. It stays at an address this console no longer lists, until the key is
                restored. Sweep to a super-main in step 5 first.
              </li>
            </ul>
          </div>
        )}
      </Modal>

      <Modal
        open={confirm === 'split' && Boolean(split)}
        title="Start this split?"
        question={null}
        confirmLabel={dryRun ? 'Start split (dry run)' : 'Start split'}
        onConfirm={() => {
          setConfirm(null);
          startSplit();
        }}
        onCancel={() => setConfirm(null)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: nothing will be broadcast and nothing is funded</h3>
          </div>
        )}
        {split && (
          <div className="modal-facts">
            <Fact label="From" mono>
              {sourceWallet ? sourceWallet.address : ''}
            </Fact>
            <Fact label="Pays">{plural(split.count, 'funding wallet')}</Fact>
            <Fact label="Each receives">
              {split.params.amountMin} to {split.params.amountMax} HYPE
            </Fact>
            <Fact label="Costs about">{split.cost ? `${showUnits(split.cost.totalWei)} HYPE` : '—'}</Fact>
            <Fact label="Through">Relay, 4 to 8 minutes apart</Fact>
          </div>
        )}
        {!dryRun && <p>It starts at once and sends real HYPE. It can be paused in step 4; cancelling is final.</p>}
      </Modal>

      <Modal
        open={confirm === 'divide'}
        title={`Divide ${plural(targets.length, 'funding wallet')} across ${superMains.length} super-mains?`}
        question={null}
        confirmLabel={dryRun ? `Start ${plural(groups.filter((g) => g.targets.length).length, 'split')} (dry run)` : `Start ${plural(groups.filter((g) => g.targets.length).length, 'split')}`}
        onConfirm={() => {
          setConfirm(null);
          divide();
        }}
        onCancel={() => setConfirm(null)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: nothing will be broadcast and nothing is funded</h3>
          </div>
        )}
        <div className="modal-facts">
          <Fact label="Each receives">
            {sizing.amountMin} to {sizing.amountMax} HYPE
          </Fact>
          {groups.map((g) => (
            <Fact key={g.source.id} label={`${short(g.source.address)} pays`}>
              {plural(g.targets.length, 'wallet')}, up to about {showUnits(splitCeilingWei(g.targets.length, sizing))} HYPE
            </Fact>
          ))}
        </div>
        <p>
          One split starts from every super-main at once, each paying only its own share through Relay. There is no preview
          to read first: each split is checked by the server as it starts.
        </p>
        {!dryRun && <p>The splits send real HYPE as soon as they start.</p>}
      </Modal>
    </Step>
  );
}
