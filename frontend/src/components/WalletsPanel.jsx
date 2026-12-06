import { useEffect, useRef, useState } from 'react';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Address from './Address.jsx';
import Modal, { Fact } from './Modal.jsx';
import BackupControls from './BackupControls.jsx';
import { showUnits, isPositive } from '../lib/amounts.js';
import { scopeOf } from '../lib/scopes.js';
import ClaimSeasoned from '../season/ClaimSeasoned.jsx';

/**
 * Step 2: the bundle wallets.
 *
 * Generate or import them, label them, back them up and delete them. The table
 * is read-only apart from the label and the delete: what each wallet is funded
 * with is decided in the Fund panel below, and what it buys in the Launch step.
 * The token column appears once a token address is set.
 */
export default function WalletsPanel({
  scope = 'launch',
  step,
  wallets,
  allWallets,
  quote,
  token,
  setToken,
  tokenSymbol,
  maxWallets,
  reload,
  report,
  nums = {},
}) {
  const [count, setCount] = useState(5);
  const [showImport, setShowImport] = useState(false);
  const [keys, setKeys] = useState('');
  // The label the next generated or imported wallets are given.
  const sc = scopeOf(scope);
  const transfer = sc.name === 'transfer';
  const role = sc.targets;
  const defaultLabel = role === 'dest' ? 'dest' : 'bundle';
  // 'bundle wallets' on launch, 'destination wallets' on transfer.
  const noun = transfer ? 'destination' : 'bundle';
  const [labelText, setLabelText] = useState(defaultLabel);
  const [busy, setBusy] = useState('');
  // Ticked wallet ids. Only ever bundle wallets reach a delete.
  const [picked, setPicked] = useState(() => new Set());
  // The wallets the delete confirmation is asking about, frozen when it opened.
  const [deleting, setDeleting] = useState(null);
  const [now, setNow] = useState('');
  const [outcome, setOutcome] = useState(null);
  const erc20 = quote && !quote.native;
  const hasToken = !transfer && Boolean(token);

  async function act(name, fn) {
    setBusy(name);
    try {
      report(await fn());
      await reload();
    } catch {
      // Mutating calls already toasted the server's sentence.
    } finally {
      setBusy('');
    }
  }

  const bundleRoom = Math.max(0, maxWallets - wallets.length);
  const funded = wallets.filter((w) => isPositive(w.hype)).length;

  const chosen = wallets.filter((w) => picked.has(w.id));
  const chosenFunded = chosen.filter((w) => isPositive(w.hype) || isPositive(w.quote) || isPositive(w.token));
  const allPicked = wallets.length > 0 && chosen.length === wallets.length;
  const somePicked = chosen.length > 0 && !allPicked;

  // indeterminate is a property, not an attribute: JSX cannot set it.
  const allBox = useRef(null);
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = somePicked;
  }, [somePicked]);

  // A wallet that has gone must not stay ticked: the set feeds a delete loop.
  useEffect(() => {
    setPicked((prev) => {
      if (!prev.size) return prev;
      const live = new Set(wallets.map((w) => w.id));
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [wallets]);

  function tick(id, on) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /**
   * Delete wallets one at a time. Every DELETE rewrites the whole keystore, and
   * a failure has to be attributable to one wallet rather than to "the batch".
   */
  async function runDeletes(list) {
    setBusy('delete');
    setOutcome(null);
    const results = [];
    for (const w of list) {
      setNow(w.id);
      try {
        await api.removeWallet(w.id);
        results.push({ id: w.id, address: w.address, ok: true });
      } catch (err) {
        results.push({ id: w.id, address: w.address, ok: false, error: err.message });
      }
    }
    setNow('');
    setPicked(new Set());
    setOutcome(results);
    const failed = results.filter((r) => !r.ok).length;
    report(`${results.length - failed} wallet(s) archived${failed ? `, ${failed} failed` : ''}`);
    await reload().catch(() => {});
    setBusy('');
  }

  const pending = deleting || [];
  const one = pending.length === 1 ? pending[0] : null;
  const pendingFunded = pending.filter((w) => isPositive(w.hype) || isPositive(w.quote) || isPositive(w.token));
  const pendingHype = pending.reduce((s, w) => s + BigInt(w.hype || 0), 0n);

  return (
    <Step {...step}>
      <p className="lede">
        {transfer ? (
          "Destination wallets receive the send and are swept back to the source. They are separate from the Launch tab's bundle wallets."
        ) : (
          <>
            Each bundle wallet buys after the launch lands, one at a time, behind the creator's first buy. This table is
            where the run is sized: fund them in step {nums.fund}, give each a buy amount in step {nums.launch}.
          </>
        )}
      </p>

      <div className="stats">
        <div className="stat">
          <span>{transfer ? 'Destination wallets' : 'Bundle wallets'}</span>
          <b>
            {wallets.length} <span className="stat-of">/ {maxWallets}</span>
          </b>
          <span className="stat-of">{bundleRoom > 0 ? `room for ${bundleRoom} more` : 'full'}</span>
        </div>
        <div className="stat">
          <span>Funded</span>
          <b>
            {funded} <span className="stat-of">of {wallets.length}</span>
          </b>
        </div>
      </div>

      <div className="row">
        <span className="ctl-label">Create</span>
        <Busy
          className="btn-primary"
          busy={busy === 'bundle'}
          disabled={bundleRoom === 0}
          title={bundleRoom === 0 ? `at the ${maxWallets}-wallet limit: delete some to add more` : ''}
          onClick={() =>
            act('bundle', async () => {
              const n = Math.min(Math.max(1, Math.floor(Number(count) || 1)), bundleRoom);
              await api.generate(n, labelText.trim() || defaultLabel, role);
              return `${n} ${noun} wallet(s) generated`;
            })
          }
        >
          Generate {noun} wallets
        </Busy>
        <input
          type="number"
          min="1"
          max={bundleRoom || 1}
          value={count}
          onChange={(e) => setCount(e.target.value)}
          title="how many"
        />
        <input
          value={labelText}
          placeholder="label"
          title="label for the new wallets"
          onChange={(e) => setLabelText(e.target.value)}
        />
        <button className="ghost" onClick={() => setShowImport((v) => !v)}>
          Import {noun} keys
        </button>
      </div>

      <div className="row">
        <span className="ctl-label">Utility</span>
        <Busy busy={busy === 'reload'} className="quiet" onClick={() => act('reload', async () => 'balances refreshed')}>
          Refresh balances
        </Busy>
        {/* The same control, with the same typed confirmation, as the dev
            wallet's. The third one reads the SAME selection the bulk delete
            below reads, so "export selected" and "delete selected" can never
            disagree about which wallets they mean. */}
        <BackupControls scope={sc.name} wallets={allWallets} report={report} />
        <BackupControls
          scope={sc.name}
          wallets={allWallets}
          role={role}
          label={transfer ? 'Export destination' : 'Export bundle'}
          report={report}
        />
        {chosen.length > 0 && (
          <BackupControls
            scope={sc.name}
            wallets={allWallets}
            walletIds={chosen.map((w) => w.id)}
            label={`Export ${chosen.length} selected`}
            report={report}
          />
        )}
      </div>

      {/* Aged seed wallets from the Season tab, taken into this panel's wallets. */}
      <ClaimSeasoned to={transfer ? 'transfer' : 'launch'} room={bundleRoom} refresh={wallets} reload={reload} report={report} />

      {showImport && (
        <div className="row">
          <textarea
            rows="3"
            className="keys-field"
            placeholder={`${noun} wallet private keys, one per line`}
            value={keys}
            onChange={(e) => setKeys(e.target.value)}
          />
          <Busy
            className="btn-primary"
            busy={busy === 'import'}
            disabled={!keys.trim()}
            onClick={() =>
              act('import', async () => {
                const made = await api.importKeys(
                  keys.split('\n').map((k) => k.trim()).filter(Boolean),
                  labelText.trim() || defaultLabel,
                  role
                );
                setKeys('');
                return `${made.length} ${noun} wallet(s) imported`;
              })
            }
          >
            Import
          </Busy>
        </div>
      )}

      {!transfer && (
        <div className="row">
          <span className="ctl-label">Token</span>
          <input
            className="key-field"
            placeholder="Token (optional)"
            autoComplete="off"
            spellCheck="false"
            value={token}
            onChange={(e) => setToken(e.target.value.trim())}
          />
          <span className="hint">
            {token
              ? tokenSymbol
                ? `showing ${tokenSymbol} balances; the sweep can include it`
                : 'its balances are shown below and the sweep can include it'
              : 'an address adds a token column here and a token step to the sweep'}
          </span>
        </div>
      )}

      <div className="table-scroll">
        <table className="wallet-list">
          <thead>
            <tr>
              <th>
                <input
                  ref={allBox}
                  type="checkbox"
                  checked={allPicked}
                  disabled={!wallets.length || busy === 'delete'}
                  title={`select every ${noun} wallet`}
                  onChange={(e) => setPicked(e.target.checked ? new Set(wallets.map((b) => b.id)) : new Set())}
                />
              </th>
              <th>Address</th>
              <th>Label</th>
              <th>HYPE</th>
              {erc20 && <th>{quote.symbol}</th>}
              {hasToken && <th>{tokenSymbol || 'Token'}</th>}
              <th />
            </tr>
          </thead>
          <tbody>
            {wallets.length === 0 && (
              <tr>
                <td colSpan={5 + (erc20 ? 1 : 0) + (hasToken ? 1 : 0)} className="hint">
                  No {noun} wallets yet. Generate or import some above.
                </td>
              </tr>
            )}
            {wallets.map((w) => (
              <tr key={w.id}>
                <td>
                  <input
                    type="checkbox"
                    checked={picked.has(w.id)}
                    disabled={busy === 'delete'}
                    title="select for export or delete"
                    onChange={(e) => tick(w.id, e.target.checked)}
                  />
                </td>
                <td className="addr">
                  <Address value={w.address} />
                </td>
                <td>{w.label}</td>
                <td>
                  <span className={`bal ${isPositive(w.hype) ? '' : 'zero'}`}>{showUnits(w.hype)}</span>
                </td>
                {erc20 && (
                  <td>
                    <span className={`bal ${isPositive(w.quote) ? '' : 'zero'}`}>
                      {showUnits(w.quote, quote.decimals)}
                    </span>
                  </td>
                )}
                {hasToken && (
                  <td>
                    <span className={`bal ${isPositive(w.token) ? '' : 'zero'}`}>{showUnits(w.token, 18)}</span>
                  </td>
                )}
                <td>
                  <button
                    className="link"
                    disabled={busy === 'delete'}
                    title="delete this wallet"
                    aria-label={`delete ${w.address}`}
                    onClick={() => setDeleting([w])}
                  >
                    {now === w.id ? 'deleting…' : '×'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {chosen.length > 0 && (
        <div className="row" style={{ marginTop: 12 }}>
          <Busy busy={busy === 'delete'} className="danger" onClick={() => setDeleting(chosen)}>
            Delete {chosen.length} wallet{chosen.length === 1 ? '' : 's'}
          </Busy>
          <button className="link" disabled={busy === 'delete'} onClick={() => setPicked(new Set())}>
            clear selection
          </button>
          <span className="hint">
            {chosenFunded.length > 0
              ? `${chosenFunded.length} of ${chosen.length} hold${chosenFunded.length === 1 ? 's' : ''} funds: sweep first`
              : 'none of them hold funds'}
          </span>
        </div>
      )}

      {outcome && (
        <div className={`notice ${outcome.some((r) => !r.ok) ? 'danger' : ''}`}>
          <h3>
            {outcome.filter((r) => r.ok).length} of {outcome.length} deleted
            {outcome.some((r) => !r.ok) ? ` · ${outcome.filter((r) => !r.ok).length} failed` : ''}
          </h3>
          <ul>
            {outcome.every((r) => r.ok) && (
              <li>
                Out of the keystore, and their keys are in the archive on the server. If any of that was a mistake,{' '}
                <code>npm run archive:restore</code> there is the way back.
              </li>
            )}
            {outcome
              .filter((r) => !r.ok)
              .map((r) => (
                <li key={r.id}>
                  {r.address}: {r.error}. Still in the keystore; try again.
                </li>
              ))}
          </ul>
        </div>
      )}

      <Modal
        open={pending.length > 0}
        danger
        title={one ? 'Delete this wallet?' : `Delete ${pending.length} ${noun} wallets?`}
        question={null}
        confirmLabel={`Delete ${pending.length} wallet${pending.length === 1 ? '' : 's'}`}
        onConfirm={() => {
          const list = pending;
          setDeleting(null);
          if (list.length) runDeletes(list);
        }}
        onCancel={() => setDeleting(null)}
      >
        <div className="modal-facts">
          {one ? (
            <>
              <Fact label="Address" mono>
                {one.address}
              </Fact>
              <Fact label="Role">{one.role}</Fact>
              <Fact label="HYPE">{showUnits(one.hype)}</Fact>
            </>
          ) : (
            <>
              <Fact label="Wallets">{pending.length} {noun} wallets</Fact>
              <Fact label="Total HYPE">{showUnits(pendingHype.toString())}</Fact>
              <Fact label="Holding funds">
                {pendingFunded.length} of {pending.length}
              </Fact>
            </>
          )}
        </div>

        <p>
          {one ? 'The key is' : 'The keys are'} <b>archived, not destroyed</b>. {one ? 'This wallet leaves' : 'These wallets leave'}{' '}
          the keystore and {one ? 'its key moves' : 'their keys move'} to an archive beside it, encrypted the same way
          under the same passphrase. Nothing in this console can reach {one ? 'it' : 'them'}: restoring is{' '}
          <code>npm run archive:restore</code> on the server, and <code>npm run archive:purge</code> there is what
          erases a key for good.
        </p>
        <p className="hint">
          The archive keeps the last 100 deletions per user. Past that, each delete destroys the oldest archived key; the
          activity log records it by address.
        </p>

        {pendingFunded.length > 0 && (
          <div className="notice danger">
            <h3>
              {pendingFunded.length === 1
                ? one
                  ? 'This wallet holds funds'
                  : '1 of these wallets holds funds'
                : `${pendingFunded.length} of these wallets hold funds`}
            </h3>
            <ul>
              <li>
                <b className="crux">{showUnits(pendingHype.toString())} HYPE</b> becomes{' '}
                <b className="crux">unspendable</b> the moment {one ? 'this wallet is' : 'these wallets are'} archived, and
                stays that way until {one ? 'it is' : 'they are'} restored from the server. Deleting does not return it to
                the {transfer ? 'source' : 'dev'} wallet.
              </li>
              <li>
                Cancel, run the <b>Sweep</b>{transfer ? '' : <> in step {nums.sweep}</>}, then delete: it empties{' '}
                {one ? 'the wallet' : 'these wallets'} into the {transfer ? 'source' : 'dev'} wallet first.
              </li>
              {!one &&
                pendingFunded.slice(0, 6).map((w) => (
                  <li key={w.id}>
                    {w.address}: {showUnits(w.hype)} HYPE
                  </li>
                ))}
              {!one && pendingFunded.length > 6 && <li>...and {pendingFunded.length - 6} more with a balance.</li>}
            </ul>
          </div>
        )}

        {!transfer && (
        <p className="hint">
          Token balances count only when a token address is set above. If {one ? 'this wallet' : 'any of these'} still
          holds a launched token, sell it in step {nums.sell} first.
        </p>
        )}
      </Modal>
    </Step>
  );
}
