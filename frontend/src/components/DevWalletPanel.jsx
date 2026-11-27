import { useState } from 'react';
import * as api from '../api.js';
import Step from './Step.jsx';
import { Busy } from './Section.jsx';
import Modal, { Fact } from './Modal.jsx';
import BackupControls from './BackupControls.jsx';
import Address from './Address.jsx';
import { showUnits, isPositive } from '../lib/amounts.js';

/**
 * Step 1: the dev wallet.
 *
 * Everything else here is paid for out of it: the launch fee, the funding run
 * and the gas. The keystore permits exactly ONE dev wallet, so replacing the
 * key (after an exposure or a handover) means deleting the one that is there;
 * that control lives where the wallet is.
 *
 * The delete dialog is dev-specific on purpose. "Sweep back to dev" is the
 * answer for every other wallet and no answer for this one: sweep moves funds
 * INTO it.
 */
export default function DevWalletPanel({ step, dev, wallets, quote, explorer, reload, report }) {
  const [busy, setBusy] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [key, setKey] = useState('');
  // The wallet the confirmation is asking about, frozen when it opened so the
  // figures on screen are the ones the delete runs on.
  const [deleting, setDeleting] = useState(null);
  const erc20 = quote && !quote.native;

  async function run(name, fn) {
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

  const generate = () =>
    run('dev', async () => {
      await api.generate(1, 'dev', 'dev');
      return 'dev wallet generated';
    });

  const importKey = () =>
    run('import', async () => {
      await api.importKeys([key.trim()], 'dev', 'dev');
      setKey('');
      setShowImport(false);
      return 'dev wallet imported';
    });

  const remove = (target) =>
    run('delete', async () => {
      await api.removeWallet(target.id);
      return `dev wallet ${target.address} archived`;
    });

  const holdsFunds = isPositive(deleting?.hype) || isPositive(deleting?.quote);

  return (
    <Step {...step}>
      <p className="lede">
        The dev wallet signs the launch and makes the creator's first buy inside it. It also pays for everything else
        here (the launch fee, the funding run and the gas), so it is generated first and funded first.
      </p>

      <div className="row">
        <Busy
          className="btn-primary"
          busy={busy === 'dev'}
          disabled={Boolean(dev) || busy === 'delete'}
          title={dev ? 'a dev wallet already exists' : ''}
          onClick={generate}
        >
          Generate dev wallet
        </Busy>
        <button
          className="ghost"
          disabled={Boolean(dev) || busy === 'delete'}
          title={dev ? 'a dev wallet already exists' : 'import an existing dev key'}
          onClick={() => setShowImport((v) => !v)}
        >
          Import dev key
        </button>

        {dev ? (
          <span className="hint">
            {/* Full length, with a copy button: this is the one address in the
                console that has to leave it. */}
            <Address value={dev.address} full href={explorer ? `${explorer}/address/${dev.address}` : undefined} />
          </span>
        ) : (
          <span className="hint">one wallet, generated on the server and encrypted at rest</span>
        )}
      </div>

      {dev && (
        <div className="stats">
          <div className="stat">
            <span>HYPE</span>
            <b>{showUnits(dev.hype)}</b>
          </div>
          {erc20 && (
            <div className="stat">
              <span>{quote.symbol}</span>
              <b>{showUnits(dev.quote, quote.decimals)}</b>
            </div>
          )}
        </div>
      )}

      {/* One key, not a list, and masked: a private key is the more dangerous
          thing to leave legible on a shared screen. */}
      {showImport && !dev && (
        <div className="row">
          <input
            type="password"
            className="key-field"
            placeholder="dev wallet private key"
            autoComplete="off"
            spellCheck="false"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Busy busy={busy === 'import'} disabled={!key.trim()} onClick={importKey}>
            Import
          </Busy>
          <span className="hint">it becomes the launch signer and the funding source</span>
        </div>
      )}

      {dev && (
        <div className="row">
          <BackupControls wallets={wallets} report={report} />
          <BackupControls wallets={wallets} role="dev" label="Export dev wallet" report={report} />
          <span className="spacer" />
          <Busy
            busy={busy === 'delete'}
            className="ghost"
            disabled={busy === 'dev' || busy === 'import'}
            title="delete the dev wallet: moves its key to the archive"
            onClick={() => setDeleting(dev)}
          >
            Delete dev wallet
          </Busy>
        </div>
      )}

      {/* The deposit rule is always shown. Plain when a wallet exists, a warning
          while there is none, since nothing here can fund it. */}
      <div className={dev ? 'notice' : 'notice warn'}>
        <h3>{dev ? 'Funding the dev wallet' : 'The dev wallet does not exist yet'}</h3>
        <ul>
          <li>
            Fund this address on Elysium by depositing from a plain HyperEVM wallet (arrives in 6-44 s). Never deposit
            from a contract or a 7702-delegated wallet: the funds land at an address no key controls.
          </li>
          <li>
            It needs the launch fee, the first buy, whatever the bundle wallets are funded with, and gas. Nothing in
            this console can fund it: every transfer here spends out of it.
          </li>
        </ul>
      </div>

      <Modal
        open={Boolean(deleting)}
        danger
        title="Delete the dev wallet?"
        question={null}
        confirmLabel="Delete dev wallet"
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) remove(target);
        }}
        onCancel={() => setDeleting(null)}
      >
        <div className="modal-facts">
          <Fact label="Address" mono>
            {deleting?.address}
          </Fact>
          <Fact label="Role">dev</Fact>
          <Fact label="HYPE">{showUnits(deleting?.hype)}</Fact>
          {erc20 && <Fact label={quote.symbol}>{showUnits(deleting?.quote, quote.decimals)}</Fact>}
        </div>

        <p>
          The key is <b>archived, not destroyed</b>. This wallet leaves the keystore and its key moves to an archive
          beside it, encrypted the same way under the same passphrase. Nothing in this console can reach it: restoring
          is <code>npm run archive:restore</code> on the server, and <code>npm run archive:purge</code> there is what
          erases a key for good.
        </p>
        <p className="hint">
          The archive keeps the last 100 deletions per user. Past that, each delete destroys the oldest archived key; the
          activity log records it by address.
        </p>

        {holdsFunds && (
          <div className="notice danger">
            <h3>This wallet holds funds</h3>
            <ul>
              <li>
                <b className="crux">{showUnits(deleting?.hype)} HYPE</b> becomes <b className="crux">unspendable</b>{' '}
                the moment this wallet is archived, and stays that way until it is restored from the server.
              </li>
              <li>
                Sweep does not rescue it: it moves funds INTO this wallet, not out. Cancel, send the balance to an
                address you control, then delete.
              </li>
            </ul>
          </div>
        )}

        <p className="hint">
          Selling uses the bundle wallets and never this one. A launched token sitting here has to be moved out the same
          way as the HYPE.
        </p>
      </Modal>
    </Step>
  );
}
