import { useState } from 'react';
import { Busy } from '../components/Section.jsx';
import Modal from '../components/Modal.jsx';
import { downloadSeasonBackup } from './exports.js';
import { DAY_MS, plural } from './time.js';

/**
 * A key export of the Season tab's wallets: funding wallets and seed wallets, never
 * another tab's keys.
 *
 * It is drawn wherever a wallet can be deleted, and it is also the gate: a campaign
 * refuses to start until every wallet it would fund has been exported through this
 * route, because a seed wallet nobody can sign for is money gone.
 *
 * FOUR SHAPES, ONE DIALOG:
 *   default       every funding wallet and every seed wallet (the full backup). An age
 *                 typed in the dialog narrows it to seeds funded that many days ago.
 *   fundersOnly   the funding wallets, no seeds.
 *   exportIds     exactly these wallets (a section, or the ticked rows).
 * A narrowed seed export leaves the funding wallets out unless the box is ticked: that
 * file is usually taken to use a few seeds elsewhere, and it should not carry every
 * funding wallet's key.
 *
 * The typed confirmation is deliberately not a click-through.
 *
 *   afterExport   runs only after the file was written and the list reloaded (the
 *                 "export and withdraw" button): a wallet is never set aside before its
 *                 key is in a file.
 */
export default function SeasonBackupControls({
  funders,
  seeds,
  report,
  reload,
  label = 'Export all keys',
  exportIds = null,
  fundersOnly = false,
  afterExport = null,
  selectionNoun = 'seed',
  offerFunders = true,
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [format, setFormat] = useState('json');
  const [minAge, setMinAge] = useState('');
  const [includeFunders, setIncludeFunders] = useState(false);

  const selecting = !fundersOnly && Array.isArray(exportIds);
  const everything = funders.length + seeds.length;
  const age = selecting || fundersOnly ? 0 : Math.max(0, Math.round(Number(minAge) || 0));
  const filtered = !fundersOnly && (selecting || age > 0);
  // The full backup always takes the funding wallets; a narrowed one obeys the box.
  const funderIn = filtered ? offerFunders && includeFunders : true;
  const funderCount = funderIn ? funders.length : 0;
  const now = Date.now();
  const agedSeeds = age ? seeds.filter((w) => w.fundedAt && now - Date.parse(w.fundedAt) >= age * DAY_MS).length : seeds.length;
  const count = fundersOnly ? funders.length : selecting ? exportIds.length + funderCount : age ? agedSeeds + funderCount : everything;

  async function run() {
    setBusy(true);
    try {
      const request = fundersOnly
        ? { fundersOnly: true, format }
        : selecting
          ? // The route exports exactly the ids it is given, so the funding wallets ride along as ids.
            { walletIds: funderIn ? [...exportIds, ...funders.map((w) => w.id)] : exportIds, format }
          : { minAgeDays: age, includeFunders: funderIn, format };
      const out = await downloadSeasonBackup(request);
      report(`${plural(out.count, 'key')} written to ${out.name}. Store it offline.`);
      // The export marked these wallets backed up on the server; the list on screen is stale.
      if (reload) await reload();
      if (afterExport) await afterExport();
    } catch {
      // The api client already announced the refusal. Nothing was withdrawn.
    } finally {
      setBusy(false);
    }
  }

  const fundingWord = plural(funders.length, 'funding wallet');

  return (
    <>
      <Busy
        busy={busy}
        className="ghost"
        disabled={fundersOnly ? !funders.length : selecting ? !exportIds.length : !everything}
        onClick={() => {
          setTyped('');
          setFormat('json');
          setMinAge('');
          setIncludeFunders(false);
          setOpen(true);
        }}
      >
        {label}
      </Busy>

      <Modal
        open={open}
        danger
        title={`This downloads the private key of ${plural(count, 'wallet')}`}
        question={null}
        confirmLabel={format === 'xlsx' ? 'Download XLSX' : 'Download'}
        confirmDisabled={typed !== 'EXPORT' || count === 0}
        onConfirm={() => {
          setOpen(false);
          run();
        }}
        onCancel={() => setOpen(false)}
      >
        <p>
          Anyone who opens that file can spend every wallet in it. These are the Season tab's wallets only, never the
          Launch or Transfer tab's keys.{' '}
          {fundersOnly
            ? `It holds the ${fundingWord} and no seed wallets.`
            : selecting
              ? `It holds the ${plural(exportIds.length, `${selectionNoun} wallet`)} you picked${funderIn ? `, plus the ${fundingWord}` : offerFunders ? ' and no funding wallets' : ''}.`
              : age
                ? `It holds the ${plural(agedSeeds, 'seed wallet')} funded ${plural(age, 'day')} ago or earlier${funderIn ? `, plus the ${fundingWord}` : ' and no funding wallets'}.`
                : `It holds the ${fundingWord} and all ${plural(seeds.length, 'seed wallet')}.`}
        </p>
        <p className="hint">
          Exporting records these wallets as backed up. A campaign funds no wallet without that record.
          {age > 0 ? ' Seed wallets left out by the age filter are not recorded.' : ''}
        </p>

        {!selecting && !fundersOnly && (
          <label className="modal-type">
            Only seed wallets funded at least this many days ago (blank for all)
            <input type="number" min="0" placeholder="all" value={minAge} onChange={(e) => setMinAge(e.target.value)} />
          </label>
        )}

        {filtered && offerFunders && (
          <label className="modal-check">
            <input type="checkbox" checked={includeFunders} onChange={(e) => setIncludeFunders(e.target.checked)} />
            <span>Also include the {fundingWord} in this file. They hold the HYPE that pays for campaigns.</span>
          </label>
        )}

        <label>
          File format
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="json">JSON: the full record (address, key, role, label, funding time)</option>
            <option value="xlsx">XLSX: public address, private key, type, funded at, days since funded</option>
          </select>
        </label>
        <label className="modal-type">
          Type EXPORT to continue.
          <input data-autofocus value={typed} autoComplete="off" spellCheck="false" onChange={(e) => setTyped(e.target.value)} />
        </label>
      </Modal>
    </>
  );
}
