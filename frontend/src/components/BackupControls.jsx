import { useState } from 'react';
import { downloadBackup } from '../api.js';
import { Busy } from './Section.jsx';
import Modal from './Modal.jsx';
import { assertBackupScope, describeBackup, resolveBackupScope } from './backupScope.js';

/**
 * "Download backup": one tab's private keys, in one file, for the operator to
 * keep offline: the dev and bundle wallets on Launch, the source and destination
 * wallets on Transfer, never both. A backup is what makes a delete survivable, so
 * it is drawn wherever a wallet can be deleted, and each place hands it the keys
 * it is standing in front of.
 *
 * THREE SHAPES, ONE DIALOG, the same three /api/wallets/backup accepts:
 *   default        every wallet of the scope: the dev wallet and the bundle
 *                  wallets, or the source wallet and the destination wallets.
 *   { role }       one tier only (the dev wallet or the bundle wallets; the
 *                  source wallet or the destination wallets).
 *   { walletIds }  exactly the rows ticked in the wallets table.
 * The dialog states the exact count and the exact tier every time, because the
 * count is the only thing that tells an operator which file they are holding.
 *
 * THE FORMAT IS CHOSEN INSIDE THE DIALOG (JSON, CSV or an XLSX sheet), and it
 * starts at JSON every time the dialog opens, so a format picked for one file is
 * never silently carried into the next.
 *
 * The typed confirmation is deliberately not a click-through: this hands over
 * live private keys, and a mis-click should not be enough to do it.
 *
 *   wallets    the console's full list; this filters it to the floor itself.
 *   scope      REQUIRED: 'launch' or 'transfer'. The same value drives the dialog's
 *              count and the file the backend is asked for, so they cannot
 *              describe different wallets. There is no default.
 *   role       one tier only ('dev' or 'bundle'; 'source' or 'dest' on transfer).
 *   walletIds  exactly these ids (the ticked rows). Wins over role.
 */
function ScopedBackupControls({
  scope,
  wallets,
  report,
  role = null,
  walletIds = null,
  label = 'Download backup',
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [format, setFormat] = useState('json');

  const { kind, wallets: covered, tabCount } = resolveBackupScope(wallets, { scope, role, walletIds });
  const count = covered.length;
  const { title, covers } = describeBackup({ scope, kind, count, tabCount, role });

  async function run(format) {
    setBusy(true);
    try {
      report(await downloadBackup({ scope, role, walletIds, format }));
    } catch (err) {
      report(`ERROR: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* .ghost, never .spend: an export moves no money. It is the most
          dangerous button on the panel and still not a spending one — the
          vermilion is spent in the dialog, where the consequence is. */}
      <Busy
        busy={busy}
        className="ghost"
        disabled={!count}
        onClick={() => {
          setTyped('');
          setFormat('json');
          setOpen(true);
        }}
      >
        {label}
      </Busy>

      <Modal
        open={open}
        danger
        title={title}
        question={null}
        confirmLabel={format === 'json' ? 'Download' : `Download ${format.toUpperCase()}`}
        confirmDisabled={typed !== 'EXPORT'}
        onConfirm={() => {
          setOpen(false);
          run(format);
        }}
        onCancel={() => setOpen(false)}
      >
        <p>Anyone who opens that file can spend every one of them. {covers}</p>
        <label>
          File format
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="json">JSON — the full record: address, label, role, key</option>
            <option value="csv">CSV — one row per wallet, for checking addresses in a spreadsheet</option>
            <option value="xlsx">XLSX — Excel sheet: public address, private key</option>
          </select>
        </label>
        <label className="modal-type">
          Type EXPORT to continue.
          <input
            data-autofocus
            value={typed}
            autoComplete="off"
            spellCheck="false"
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
      </Modal>
    </>
  );
}

/**
 * A missing or unknown scope degrades to a disabled button: a render-time throw
 * would unmount the whole console. The pure helpers and downloadBackup still
 * throw, so nothing can be exported without a scope.
 */
export default function BackupControls(props) {
  try {
    assertBackupScope(props.scope);
  } catch (err) {
    return (
      <button className="ghost" disabled title={err.message}>
        {props.label || 'Download backup'}
      </button>
    );
  }
  return <ScopedBackupControls {...props} />;
}
