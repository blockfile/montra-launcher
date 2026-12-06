import { useEffect, useMemo, useState } from 'react';
import { notify } from '../api.js';
import Step from '../components/Step.jsx';
import { Busy } from '../components/Section.jsx';
import Address from '../components/Address.jsx';
import Modal, { Fact } from '../components/Modal.jsx';
import { showUnits } from '../lib/amounts.js';
import * as season from './api.js';
import SeasonBackupControls from './SeasonBackupControls.jsx';
import { downloadHandoffKeys, downloadHandoffs } from './exports.js';
import { tabWord } from './backupRows.js';
import { STATUS_WORDS, orderByStatus, seedStatus, statusCounts } from './seedStatus.js';
import { HOUR_MS, clock, plural, toMs } from './time.js';

const MAX_GENERATE = 5000;
// Thousands of seed wallets are ordinary here. A section draws this many rows and offers
// the rest a page at a time; counts, select-all and exports always cover the whole section.
const PAGE = 200;

const ageText = (fundedAt, now) => {
  const at = toMs(fundedAt);
  if (at === null) return '—';
  const hours = Math.max(0, Math.floor((now - at) / HOUR_MS));
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h`;
};

/**
 * Step 2: the seed wallets.
 *
 * Fresh wallets that receive exactly one transfer and then sit. They are generated here,
 * never imported. The table is organised by the one question an operator has about a
 * seed wallet: can it be used yet. Ready / Not ready yet (and why) / Withdrawn.
 *
 * Readiness is judged on this browser's clock from each wallet's own funding time,
 * against the server's minimum age, so a wallet crosses into Ready without a reload.
 */
export default function SeedPanel({ step, seeds, funders, minHours, graduated, explorer, reload, reloadSeasoned, report }) {
  const [busy, setBusy] = useState('');
  const [count, setCount] = useState(50);
  const [ticked, setTicked] = useState(() => new Set());
  const [deleting, setDeleting] = useState(null);
  const [progress, setProgress] = useState('');
  const [outcome, setOutcome] = useState(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(null); // 'asc' | 'desc' on the funding time
  const [shown, setShown] = useState({});
  const [handoffSearch, setHandoffSearch] = useState('');
  const [handoffShown, setHandoffShown] = useState(PAGE);
  const [keysFor, setKeysFor] = useState(null);
  const [keysTyped, setKeysTyped] = useState('');
  const [keysFormat, setKeysFormat] = useState('json');
  const [now, setNow] = useState(() => Date.now());

  const statusOf = (w) => seedStatus(w, { minHours, now });
  const anyAging = seeds.some((w) => w.fundedAt && !w.withdrawn && !statusOf(w).ready);
  // An aging wallet crosses the line on the clock, with no request; a minute is fine enough.
  useEffect(() => {
    if (!anyAging) return undefined;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [anyAging]);

  // A wallet that has gone must not stay ticked: the set feeds a delete and an export.
  useEffect(() => {
    setTicked((prev) => {
      if (!prev.size) return prev;
      const live = new Set(seeds.map((w) => w.id));
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [seeds]);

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

  const wanted = Math.min(MAX_GENERATE, Math.max(1, Math.round(Number(count) || 0)));
  const sections = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = (w) => !q || w.address.toLowerCase().includes(q);
    const arrange = (list) => {
      const kept = list.filter(matches);
      if (!sort) return kept;
      const dir = sort === 'asc' ? 1 : -1;
      const at = (w) => toMs(w.fundedAt);
      return [...kept].sort((a, b) => {
        const va = at(a);
        const vb = at(b);
        if (va === null && vb === null) return 0;
        if (va === null) return 1;
        if (vb === null) return -1;
        return (va - vb) * dir;
      });
    };
    const st = (w) => seedStatus(w, { minHours, now });
    const active = seeds.filter((w) => !w.withdrawn);
    return {
      ready: arrange(active.filter((w) => st(w).ready)),
      notReady: arrange(orderByStatus(active.filter((w) => !st(w).ready), st)),
      withdrawn: arrange(seeds.filter((w) => w.withdrawn)),
      filtering: Boolean(q),
    };
  }, [seeds, search, sort, minHours, now]);

  const unprotected = seeds.filter((w) => !w.backedUp);
  const unclaimed = seeds.filter((w) => !w.claimed);
  const funded = seeds.filter((w) => w.fundedAt).length;
  const withdrawnCount = seeds.filter((w) => w.withdrawn).length;
  const readyCount = seeds.filter((w) => !w.withdrawn && statusOf(w).ready).length;
  const agingCount = seeds.filter((w) => !w.withdrawn && statusOf(w).key === 'aging').length;
  const tickedHere = seeds.filter((w) => ticked.has(w.id));
  const link = (address) => (explorer ? `${explorer}/address/${address}` : '');

  const toggleTick = (id) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // One request per wallet, carrying on past refusals: the server refuses a seed wallet a live
  // campaign still owes a transfer to, and names the campaign.
  async function runDeletes(list) {
    setBusy('delete');
    setOutcome(null);
    const results = [];
    for (const [i, w] of list.entries()) {
      setProgress(`deleting ${i + 1} of ${list.length}`);
      try {
        await season.removeWallet(w.id, { quiet: true });
        results.push({ id: w.id, address: w.address, ok: true });
      } catch (err) {
        results.push({ id: w.id, address: w.address, ok: false, error: err.message });
      }
    }
    setProgress('');
    setTicked(new Set());
    setOutcome(results);
    const failed = results.filter((r) => !r.ok).length;
    report(`${plural(results.length - failed, 'seed wallet')} archived${failed ? `, ${failed} refused` : ''}`);
    await reload().catch(() => {});
    setBusy('');
  }

  async function withdrawList(list) {
    setBusy('withdraw');
    try {
      await season.withdraw(list.map((w) => w.id));
      report(`${plural(list.length, 'seed wallet')} withdrawn: no tab can claim them until they are restored`);
      setTicked(new Set());
      await reload();
      await reloadSeasoned();
    } catch {
      // Already announced.
    } finally {
      setBusy('');
    }
  }

  async function restoreIds(ids) {
    setBusy('restore');
    try {
      await season.restore(ids);
      report(`${plural(ids.length, 'seed wallet')} restored to the pool`);
      await reload();
      await reloadSeasoned();
    } catch {
      // Already announced.
    } finally {
      setBusy('');
    }
  }

  function amountCell(w) {
    if (!w.amountWei) return <span className="hint">—</span>;
    if (w.transferStatus === 'funded') return <span className="bal">{showUnits(w.amountWei)}</span>;
    if (w.transferStatus === 'abandoned') return <span className="bal short">abandoned</span>;
    if (w.transferStatus === 'simulated') return <span className="hint">{showUnits(w.amountWei)} simulated</span>;
    if (w.transferStatus === 'deposited') return <span className="hint">{showUnits(w.amountWei)} on its way</span>;
    return <span className="hint">{showUnits(w.amountWei)} due</span>;
  }

  function seedSection(key, title, hint, list, { accent = 'grey', showStatus = false } = {}) {
    if (!list.length) return null;
    const limit = shown[key] || PAGE;
    const rows = list.slice(0, limit);
    const ids = list.map((w) => w.id);
    const allInSection = ids.every((id) => ticked.has(id));
    return (
      <div style={{ marginTop: 16 }}>
        <div className="seed-group-head" style={{ '--group-accent': `var(--${accent})`, '--group-tint': `var(--tint-${accent})` }}>
          <b>{title}</b>
          <span className="hint">{hint}</span>
          <span className="row" style={{ marginLeft: 'auto' }}>
            <SeasonBackupControls funders={funders} seeds={list} report={report} reload={reload} exportIds={ids} label={`Export ${list.length}`} />
          </span>
        </div>
        <div className="table-scroll scroll-y" style={{ maxHeight: 460, overflowY: 'auto' }}>
          <table className="wallet-list">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={allInSection}
                    title={`select all ${list.length} in this section`}
                    onChange={(e) =>
                      setTicked((prev) => {
                        const next = new Set(prev);
                        for (const id of ids) {
                          if (e.target.checked) next.add(id);
                          else next.delete(id);
                        }
                        return next;
                      })
                    }
                  />
                </th>
                <th className="num">No.</th>
                <th>Address</th>
                <th>Amount</th>
                <th>Campaign</th>
                <th
                  className="sortable"
                  title="sort by funding time"
                  onClick={() => setSort((cur) => (cur === null ? 'asc' : cur === 'asc' ? 'desc' : null))}
                >
                  Funded at {sort === 'asc' ? '↑' : sort === 'desc' ? '↓' : ''}
                </th>
                <th>Age</th>
                {showStatus && <th>Status</th>}
                <th>Key</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((w, i) => {
                const status = showStatus ? statusOf(w) : null;
                return (
                  <tr key={w.id}>
                    <td>
                      <input type="checkbox" checked={ticked.has(w.id)} aria-label={`select ${w.address}`} onChange={() => toggleTick(w.id)} />
                    </td>
                    <td className="num hint">{i + 1}</td>
                    <td className="addr">
                      <Address value={w.address} plain href={link(w.address)} />
                    </td>
                    <td>{amountCell(w)}</td>
                    <td>{w.campaignName ? w.campaignName : <span className="hint">{w.claimed ? 'claimed' : 'none'}</span>}</td>
                    <td title={w.fundedAt || ''}>{w.fundedAt ? clock(w.fundedAt, now) : <span className="hint">—</span>}</td>
                    <td>{w.fundedAt ? ageText(w.fundedAt, now) : <span className="hint">—</span>}</td>
                    {status && (
                      <td>
                        <span className={`fund-state${status.tone ? ` is-${status.tone}` : ''}`}>{status.label}</span>
                      </td>
                    )}
                    <td>
                      <span className={`fund-state ${w.backedUp ? 'is-in' : 'is-part'}`}>{w.backedUp ? 'backed up' : 'no backup'}</span>
                    </td>
                    <td>
                      <span className="row">
                        {w.withdrawn && (
                          <button type="button" className="link" disabled={busy === 'restore'} title="return this wallet to the pool" onClick={() => restoreIds([w.id])}>
                            restore
                          </button>
                        )}
                        <button
                          type="button"
                          className="link"
                          disabled={busy === 'delete'}
                          title="delete this seed wallet"
                          aria-label={`delete ${w.address}`}
                          onClick={() => setDeleting([w])}
                        >
                          ×
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {list.length > rows.length && (
          <div className="row">
            <span className="hint">
              showing {rows.length} of {list.length}
            </span>
            <button type="button" className="link" onClick={() => setShown((s) => ({ ...s, [key]: limit + PAGE }))}>
              show {Math.min(PAGE, list.length - rows.length)} more
            </button>
          </div>
        )}
      </div>
    );
  }

  const notReadyCounts = statusCounts(sections.notReady, statusOf);
  const readyHint = `${plural(sections.ready.length, 'wallet')} · funded ${minHours}+ hours ago · claimable by the Launch and Transfer tabs`;
  const notReadyHint = [plural(sections.notReady.length, 'wallet')]
    .concat(STATUS_WORDS.filter(([key]) => notReadyCounts[key]).map(([key, word]) => `${notReadyCounts[key]} ${word}`))
    .join(' · ');
  const withdrawnHint = `${plural(sections.withdrawn.length, 'wallet')} · held out of the pool, no tab can claim them · restore on any row`;

  // ── the hand-off record ────────────────────────────────────────────────────────────────
  const gq = handoffSearch.trim().toLowerCase();
  const handoffRows = graduated.filter(
    (g) => !gq || String(g.address || '').toLowerCase().includes(gq) || tabWord(g.to).toLowerCase().includes(gq)
  );
  const tally = ['launch', 'transfer']
    .map((to) => [to, graduated.filter((g) => g.to === to).length])
    .filter(([, n]) => n)
    .map(([to, n]) => `${n} to ${tabWord(to)}`)
    .join(', ');

  function exportHandoffs(format) {
    const out = downloadHandoffs(handoffRows, { filter: gq, format });
    report(`${plural(out.count, 'hand-off row')} written to ${out.name}: addresses, tabs and times, no keys`);
  }

  async function exportHandoffKeys(rows, format) {
    setBusy('handoffKeys');
    try {
      const out = await downloadHandoffKeys(rows, { filter: gq, format });
      if (!out.name) {
        notify(`no key could be exported for ${plural(rows.length, 'wallet')}: neither the keystore nor the archive holds them. No file was written.`, 'error');
        return;
      }
      report(
        `${plural(out.count, 'handed-off key')} written to ${out.name}. Store it offline.${out.missing.length ? ` ${out.missing.length} not found and left out.` : ''}`
      );
    } catch {
      // Already announced.
    } finally {
      setBusy('');
    }
  }

  const pending = deleting || [];
  const pendingFunded = pending.filter((w) => w.fundedAt || w.transferStatus === 'deposited');

  return (
    <Step {...step}>
      <p className="lede">
        Fresh wallets, one transfer each. Generate as many as the plan wants: they cost nothing until a campaign funds them.
        A seed wallet is never imported and is never swept.
      </p>

      <div className="stats">
        <div className="stat">
          <span>Seed wallets</span>
          <b>{seeds.length}</b>
          <span className="stat-of">{unclaimed.length} free for a campaign</span>
        </div>
        <div className="stat">
          <span>Funded</span>
          <b>
            {funded} <span className="stat-of">of {seeds.length - unclaimed.length} claimed</span>
          </b>
        </div>
        <div className="stat ok">
          <span>Ready</span>
          <b>{readyCount}</b>
          <span className="stat-of">{agingCount} still aging</span>
        </div>
        <div className="stat">
          <span>Withdrawn</span>
          <b>{withdrawnCount}</b>
        </div>
      </div>

      <div className="row">
        <span className="ctl-label">Create</span>
        <Busy
          className="btn-primary"
          busy={busy === 'generate'}
          onClick={() =>
            act('generate', async () => {
              const out = await season.generate(wanted, 'seed');
              return `${plural(out.wallets.length, 'seed wallet')} generated. Export their keys before a campaign.`;
            })
          }
        >
          Generate seed wallets
        </Busy>
        <input type="number" min="1" max={MAX_GENERATE} value={count} title={`how many, 1 to ${MAX_GENERATE}`} onChange={(e) => setCount(e.target.value)} />
        <span className="hint">1 to {MAX_GENERATE} at a time; run it again for more</span>
      </div>

      <div className="row">
        <span className="ctl-label">Keys</span>
        <SeasonBackupControls funders={funders} seeds={seeds} report={report} reload={reload} label="Export all Season keys" />
        {unprotected.length > 0 && (
          <SeasonBackupControls
            funders={funders}
            seeds={unprotected}
            report={report}
            reload={reload}
            exportIds={unprotected.map((w) => w.id)}
            label={`Export the ${unprotected.length} without a backup`}
          />
        )}
        <span className="hint">a campaign funds a seed wallet only after its key has been exported</span>
      </div>

      {unprotected.length > 0 && (
        <div className="notice warn">
          <h3>
            {unprotected.length} of {seeds.length} seed wallets have no key backup on record
          </h3>
          <ul>
            <li>
              <span className="crux">These keys exist in one encrypted file on the server and nowhere else.</span> There is no
              seed phrase behind them.
            </li>
            <li>A campaign refuses to start until every wallet in its plan has been exported at least once. Export above and keep the file offline.</li>
          </ul>
        </div>
      )}

      {seeds.length === 0 ? (
        <p className="hint">No seed wallets yet. Generate them, export their keys, and step 3 plans a schedule across them.</p>
      ) : (
        <>
          <div className="row">
            <span className="ctl-label">Find</span>
            <input
              type="search"
              className="key-field"
              value={search}
              placeholder="filter by address"
              aria-label="filter seed wallets by address"
              autoComplete="off"
              spellCheck="false"
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button type="button" className="quiet" onClick={() => setSearch('')}>
                Clear filter
              </button>
            )}
            {sort && (
              <button type="button" className="quiet" onClick={() => setSort(null)}>
                Clear sort
              </button>
            )}
          </div>

          {(progress || tickedHere.length > 0) && (
            <div className="row">
              <span className="ctl-label">Selected</span>
              {progress ? (
                <span className="hint">{progress}</span>
              ) : (
                <>
                  <span className="hint">{tickedHere.length}</span>
                  <SeasonBackupControls
                    funders={funders}
                    seeds={seeds}
                    report={report}
                    reload={reload}
                    exportIds={tickedHere.map((w) => w.id)}
                    label={`Export ${tickedHere.length}`}
                  />
                  <SeasonBackupControls
                    funders={funders}
                    seeds={seeds}
                    report={report}
                    reload={reload}
                    exportIds={tickedHere.map((w) => w.id)}
                    label={`Export and withdraw ${tickedHere.length}`}
                    afterExport={() => withdrawList(tickedHere)}
                  />
                  <Busy busy={busy === 'withdraw'} className="ghost" onClick={() => withdrawList(tickedHere)}>
                    Withdraw {tickedHere.length}
                  </Busy>
                  {tickedHere.some((w) => w.withdrawn) && (
                    <Busy busy={busy === 'restore'} className="ghost" onClick={() => restoreIds(tickedHere.filter((w) => w.withdrawn).map((w) => w.id))}>
                      Restore {tickedHere.filter((w) => w.withdrawn).length}
                    </Busy>
                  )}
                  <Busy busy={busy === 'delete'} className="danger" onClick={() => setDeleting(tickedHere)}>
                    Delete {tickedHere.length}
                  </Busy>
                  <button type="button" className="link" onClick={() => setTicked(new Set())}>
                    clear selection
                  </button>
                </>
              )}
            </div>
          )}
          <p className="hint">
            Withdraw sets a seed wallet aside: it stays here and stays backed up, and no tab's claim will take it. Restore
            undoes it.
          </p>

          {sections.filtering && sections.ready.length + sections.notReady.length + sections.withdrawn.length === 0 && (
            <p className="hint">No seed wallet has an address containing "{search.trim()}". Clear the filter to see every wallet.</p>
          )}

          {seedSection('ready', 'Ready', readyHint, sections.ready, { accent: 'jade' })}
          {seedSection('notReady', 'Not ready yet', notReadyHint, sections.notReady, { accent: 'sky', showStatus: true })}
          {seedSection('withdrawn', 'Withdrawn', withdrawnHint, sections.withdrawn, { accent: 'grey' })}

          <p className="hint">
            Amount is what the campaign sent, not a balance read back: a seed wallet receives once and is not spent from
            here. Age counts from the moment Relay filled the transfer, not from when the key was made, so the last day's
            wallets of a campaign stay younger than the first day's.
          </p>
        </>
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
              .slice(0, 8)
              .map((r) => (
                <li key={r.id}>
                  {r.address}: {r.error}
                </li>
              ))}
            {outcome.filter((r) => !r.ok).length > 8 && <li>and {outcome.filter((r) => !r.ok).length - 8} more refused.</li>}
          </ul>
        </div>
      )}

      {graduated.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="seed-group-head">
            <b>Handed off</b>
            <span className="hint">
              {plural(graduated.length, 'wallet')}
              {tally ? `: ${tally}` : ''}
            </span>
            <span className="row" style={{ marginLeft: 'auto' }}>
              <button type="button" className="quiet" disabled={!handoffRows.length} onClick={() => exportHandoffs('csv')}>
                {handoffRows.length} as CSV
              </button>
              <button type="button" className="quiet" disabled={!handoffRows.length} onClick={() => exportHandoffs('xlsx')}>
                {handoffRows.length} as XLSX
              </button>
              <Busy
                busy={busy === 'handoffKeys'}
                className="ghost"
                disabled={!handoffRows.length}
                onClick={() => {
                  setKeysTyped('');
                  setKeysFormat('json');
                  setKeysFor(handoffRows);
                }}
              >
                Export {handoffRows.length} with keys
              </Busy>
            </span>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <span className="ctl-label">Find</span>
            <input
              type="search"
              className="key-field"
              value={handoffSearch}
              placeholder="filter by address, or type launch or transfer"
              aria-label="filter handed-off wallets by address or tab"
              autoComplete="off"
              spellCheck="false"
              onChange={(e) => {
                setHandoffSearch(e.target.value);
                setHandoffShown(PAGE);
              }}
            />
            {handoffSearch && (
              <button type="button" className="quiet" onClick={() => setHandoffSearch('')}>
                Clear filter
              </button>
            )}
          </div>
          {handoffRows.length === 0 ? (
            <p className="hint">No hand-off matches "{handoffSearch.trim()}". Clear the filter to see the whole record.</p>
          ) : (
            <div className="table-scroll scroll-y" style={{ maxHeight: 300, overflowY: 'auto' }}>
              <table className="wallet-list">
                <thead>
                  <tr>
                    <th className="num">No.</th>
                    <th>Address</th>
                    <th>Tab</th>
                    <th>Handed off</th>
                    <th>Funded at</th>
                  </tr>
                </thead>
                <tbody>
                  {handoffRows.slice(0, handoffShown).map((g, i) => (
                    <tr key={`${g.id}-${g.at}`}>
                      <td className="num hint">{i + 1}</td>
                      <td className="addr">
                        <Address value={g.address} plain href={link(g.address)} />
                      </td>
                      <td>
                        <span className="fund-state">{tabWord(g.to)}</span>
                      </td>
                      <td title={g.at || ''}>{clock(g.at, now) || '—'}</td>
                      <td title={g.fundedAt || ''}>{clock(g.fundedAt, now) || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {handoffRows.length > handoffShown && (
            <div className="row">
              <span className="hint">
                showing {handoffShown} of {handoffRows.length}
              </span>
              <button type="button" className="link" onClick={() => setHandoffShown((n) => n + PAGE)}>
                show {Math.min(PAGE, handoffRows.length - handoffShown)} more
              </button>
            </div>
          )}
          <p className="hint">
            A handed-off wallet is no longer a seed wallet: the Launch or Transfer tab claimed it and spends from it now.
            There is no restore for one. The CSV and XLSX hold addresses, tabs and times only.
          </p>
        </div>
      )}

      <Modal
        open={Boolean(keysFor)}
        danger
        title={`This downloads the private key of ${plural(keysFor ? keysFor.length : 0, 'handed-off wallet')}`}
        question={null}
        confirmLabel={keysFormat === 'xlsx' ? 'Download XLSX' : 'Download'}
        confirmDisabled={keysTyped !== 'EXPORT'}
        onConfirm={() => {
          const rows = keysFor;
          const format = keysFormat;
          setKeysFor(null);
          exportHandoffKeys(rows, format);
        }}
        onCancel={() => setKeysFor(null)}
      >
        <p>
          Anyone who opens that file can spend every wallet in it. These wallets now belong to the tab that claimed each one.
          The file holds exactly the {keysFor ? keysFor.length : 0} row(s) shown{gq ? ' for the current filter' : ''}.
        </p>
        <label>
          File format
          <select value={keysFormat} onChange={(e) => setKeysFormat(e.target.value)}>
            <option value="json">JSON: the full record (address, key, tab, hand-off time, funding time)</option>
            <option value="xlsx">XLSX: public address, private key, type, funded at, days since funded, handed off at</option>
          </select>
        </label>
        <label className="modal-type">
          Type EXPORT to continue.
          <input data-autofocus value={keysTyped} autoComplete="off" spellCheck="false" onChange={(e) => setKeysTyped(e.target.value)} />
        </label>
      </Modal>

      <Modal
        open={pending.length > 0}
        danger
        title={pending.length === 1 ? 'Delete this seed wallet?' : `Delete ${pending.length} seed wallets?`}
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
            <Fact label="Address" mono>
              {pending[0].address}
            </Fact>
          ) : (
            <Fact label="Wallets">{pending.length} seed wallets</Fact>
          )}
          <Fact label="Funded or on their way">
            {pendingFunded.length} of {pending.length}
          </Fact>
          <Fact label="Without a key backup">{pending.filter((w) => !w.backedUp).length}</Fact>
        </div>
        <p>
          The key is <b>archived, not destroyed</b>: the wallet leaves the keystore and its key moves to the encrypted archive
          beside it. Restoring is <code>npm run archive:restore</code> on the server. A wallet a live campaign still owes a
          transfer to is refused and left alone.
        </p>
        {pendingFunded.length > 0 && (
          <div className="notice danger">
            <h3>{plural(pendingFunded.length, 'wallet')} already received HYPE</h3>
            <ul>
              <li>
                Deleting throws their aging away. The HYPE stays at those addresses and is reachable only by restoring the
                keys. Nothing here sweeps a seed wallet.
              </li>
            </ul>
          </div>
        )}
      </Modal>
    </Step>
  );
}
