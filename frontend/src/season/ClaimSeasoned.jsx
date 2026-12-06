import { useCallback, useEffect, useState } from 'react';
import { Busy } from '../components/Section.jsx';
import Modal, { Fact } from '../components/Modal.jsx';
import * as season from './api.js';
import { plural } from './time.js';

const WORDS = {
  launch: { noun: 'bundle', tab: 'Launch' },
  transfer: { noun: 'destination', tab: 'Transfer' },
};

/**
 * "Claim seasoned": take the N most aged seed wallets from the Season tab into this
 * panel's wallets (bundle wallets on Launch, destination wallets on Transfer).
 *
 * The wallets arrive holding their seasoning HYPE. A claim is one-way: the wallet
 * changes role on the server and the Season tab keeps only the record of where it went.
 *
 *   to        'launch' | 'transfer'
 *   room      how many more wallets this panel may hold (the server enforces the cap)
 *   refresh   anything that changes when the panel's wallets were re-read, so the
 *             available count follows a claim made elsewhere
 *   reload    re-read the panel's wallets after a claim
 */
export default function ClaimSeasoned({ to, room, refresh, reload, report }) {
  const words = WORDS[to] || WORDS.launch;
  const [pool, setPool] = useState(null); // { count, minHours } once read
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [last, setLast] = useState(null);

  const load = useCallback(async () => {
    try {
      const out = await season.seasoned();
      setPool({ count: Number(out.count) || 0, minHours: out.minHours });
    } catch {
      // Not read: the row says so, and never shows a count it does not have.
      setPool(null);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load, refresh]);

  const n = Math.max(1, Math.floor(Number(count) || 1));
  const available = pool ? pool.count : null;

  async function run() {
    setBusy(true);
    setLast(null);
    try {
      const out = await season.claim(n, to);
      setLast({ asked: n, claimed: out.claimed.length, shortfall: out.shortfall, available: out.available });
      setPool((p) => (p ? { ...p, count: out.available } : p));
      report(`${plural(out.claimed.length, 'seasoned wallet')} claimed as ${words.noun} wallets${out.shortfall ? `, ${out.shortfall} short` : ''}`);
      await reload();
    } catch {
      // The server's refusal (the wallet cap, nothing seasoned yet) was already announced.
      load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="row">
        <span className="ctl-label">Seasoned</span>
        <Busy className="ghost" busy={busy} disabled={!available} title={available ? '' : 'no seasoned seed wallet is available'} onClick={() => setConfirm(true)}>
          Claim seasoned
        </Busy>
        <input type="number" min="1" max={available || 1} value={count} title="how many seasoned wallets to claim" onChange={(e) => setCount(e.target.value)} />
        <span className="hint">
          {available === null
            ? 'the seasoned pool was not read'
            : `${available} available from the Season tab${pool.minHours !== undefined ? ` (funded ${pool.minHours}+ hours ago)` : ''}; the most aged go first`}
        </span>
        {last && last.shortfall > 0 && (
          <span className="bal short">
            asked for {last.asked}, claimed {last.claimed}: short by {last.shortfall}
          </span>
        )}
      </div>

      <Modal
        open={confirm}
        title={`Claim ${plural(n, 'seasoned wallet')} as ${words.noun} wallets?`}
        question={null}
        confirmLabel={`Claim ${n}`}
        confirmClass="btn-primary"
        onConfirm={() => {
          setConfirm(false);
          run();
        }}
        onCancel={() => setConfirm(false)}
      >
        <div className="modal-facts">
          <Fact label="Asked for">{n}</Fact>
          <Fact label="Available">{available === null ? 'not read' : available}</Fact>
          <Fact label="Room on this tab">{room}</Fact>
          <Fact label="They become">{words.noun} wallets on the {words.tab} tab</Fact>
        </div>
        <p>
          The most aged seed wallets are taken first, and they arrive holding their seasoning HYPE. <b>A claim is one-way</b>:
          a claimed wallet does not return to the Season tab.
        </p>
        {available !== null && n > available && <p>Only {available} are seasoned, so the claim will come up {n - available} short.</p>}
        {n > room && <p>This tab has room for {room} more wallets. The server refuses a claim that would pass the limit.</p>}
      </Modal>
    </>
  );
}
