import { useEffect, useRef, useState } from 'react';
import { notify } from '../api.js';
import Step from '../components/Step.jsx';
import { Busy } from '../components/Section.jsx';
import Modal, { Fact } from '../components/Modal.jsx';
import { showUnits } from '../lib/amounts.js';
import * as season from './api.js';
import { EMPTY_FORM, campaignRange, formFromParams, formProblem, paramsFromForm } from './planForm.js';
import { clock, gapText, plural } from './time.js';

const unread = (w) => w.hype === null || w.hype === undefined;

/**
 * Step 3: plan a campaign.
 *
 * How slowly the seed wallets are funded. Every dice is rolled once, at the preview:
 * which wallets land on which day, how much each receives to six decimals, how long to
 * wait between sends. The server regenerates the same plan from the previewed seed when
 * the campaign starts, so the plan on screen is the plan that runs.
 *
 * Two ways to start: one campaign on one chosen funding wallet, or one campaign on each
 * of several funding wallets (a batch), with the unclaimed seed wallets dealt between them.
 */
export default function PlanPanel({ step, funders, seeds, campaigns, planDefaults, planLimits, dryRun, reload, report }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [funderId, setFunderId] = useState('');
  const [seedCount, setSeedCount] = useState('');
  const [preview, setPreview] = useState(null);
  const [refusal, setRefusal] = useState('');
  const [busy, setBusy] = useState('');
  const [arming, setArming] = useState(false);
  const [batching, setBatching] = useState(false);
  const [seedsPer, setSeedsPer] = useState('');
  const [picked, setPicked] = useState(null);
  const [batchOut, setBatchOut] = useState(null);

  // The form starts from the server's own defaults, once: later reads must not overwrite typing.
  const filled = useRef(false);
  useEffect(() => {
    if (filled.current || !planDefaults) return;
    filled.current = true;
    setForm((f) => ({ ...f, ...formFromParams(planDefaults) }));
  }, [planDefaults]);

  // A changed parameter makes the previewed plan stale. The name is not a parameter.
  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    if (key !== 'name') setPreview(null);
  };

  // A campaign takes seed wallets no campaign has claimed. Withdrawn ones are set aside on purpose.
  const free = seeds.filter((w) => !w.claimed && !w.withdrawn);
  const claimed = seeds.filter((w) => w.claimed).length;
  const wantedSeeds = seedCount === '' ? free.length : Math.max(0, Math.min(free.length, Math.round(Number(seedCount) || 0)));
  const chosenSeeds = free.slice(0, wantedSeeds);
  const unprotected = chosenSeeds.filter((w) => !w.backedUp).length;
  const funder = funders.find((w) => w.id === funderId) || null;
  const problem = planDefaults ? formProblem(form, planLimits) : '';
  const [floor, ceiling] = campaignRange(form);

  const freeFunders = funders.filter((w) => !w.inCampaign);
  const byDefault = freeFunders.filter((w) => !w.isSplitSource && !w.isSuperMain);
  const chosenFunders = picked ? freeFunders.filter((w) => picked.includes(w.id)) : byDefault;
  const perFunder = Math.max(1, Math.round(Number(seedsPer) || 0));
  const batchCampaigns = Math.min(chosenFunders.length, Math.floor(free.length / perFunder));
  const batchFits = perFunder >= floor && perFunder <= ceiling;
  const toggle = (id) =>
    setPicked((cur) => {
      const base = cur ?? byDefault.map((w) => w.id);
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    });

  const cost = preview && preview.cost;
  const feasible = Boolean(preview && preview.feasible && preview.feasible.ok);
  const ready = Boolean(form.name.trim() && funder && feasible);
  const runningCount = campaigns.filter((c) => c.status === 'running').length;

  async function runPreview() {
    setBusy('preview');
    setRefusal('');
    try {
      const out = await season.preview({ kind: 'season', funderId: funderId || undefined, walletIds: chosenSeeds.map((w) => w.id), params: paramsFromForm(form) });
      setPreview(out);
      if (out.feasible && out.feasible.ok) report(`plan preview: ${plural(out.count, 'seed wallet')} over ${plural(out.params.days, 'day')}`);
    } catch {
      setPreview(null);
    } finally {
      setBusy('');
    }
  }

  async function startOne() {
    setBusy('start');
    setRefusal('');
    try {
      // The seed and params the preview returned: the server regenerates the same plan from them.
      await season.start(
        { kind: 'season', name: form.name.trim(), funderId, seed: preview.seed, params: preview.params, walletIds: preview.walletIds },
        { quiet: true }
      );
      report(dryRun ? 'dry-run campaign started: it funds nothing' : 'campaign started: watch it in step 4');
      setPreview(null);
      setForm((f) => ({ ...f, name: '' }));
      await reload();
    } catch (err) {
      // The server's own words, kept on screen: a toast disappears, and this may be a list to work through.
      setRefusal(err.message);
      notify('the campaign was refused: the reason is shown in step 3', 'error');
    } finally {
      setBusy('');
    }
  }

  async function startBatch() {
    setBusy('batch');
    setBatchOut(null);
    try {
      const out = await season.batch({
        params: paramsFromForm(form),
        seedsPerFunder: perFunder,
        name: form.name.trim() || undefined,
        // Always the list on screen, never the server's own choice of funding wallets.
        funderIds: chosenFunders.map((w) => w.id),
      });
      setBatchOut(out);
      setPreview(null);
      report(`${plural(out.started.length, 'campaign')} started${out.failed.length ? `, ${out.failed.length} refused` : ''}`);
      await reload();
    } catch {
      // Already announced.
    } finally {
      setBusy('');
    }
  }

  return (
    <Step {...step}>
      <p className="lede">
        How slowly the seed wallets are funded: how many days, how many wallets a day, how much each, how long between
        sends. The whole schedule is written out before anything is sent, and it runs on the server across restarts.
      </p>

      {dryRun && (
        <div className="notice warn">
          <h3>The server is in dry-run mode</h3>
          <ul>
            <li>
              <span className="crux">A dry-run campaign funds nothing.</span> Its transfers end as simulated, and no seed wallet
              ever becomes ready from one.
            </li>
            <li>
              It still claims the seed wallets it names, for good: a seed wallet belongs to one campaign, ever. Try a dry run
              on a few seed wallets you can spare, not on the pool.
            </li>
            <li>A dry-run campaign is never resumed live, and a live one is never resumed in dry-run mode.</li>
          </ul>
        </div>
      )}

      <div className="grid">
        <label className="half">
          Campaign name
          <input value={form.name} onChange={set('name')} placeholder="e.g. december seasoning" maxLength={80} />
        </label>
        <label className="half">
          Funding wallet{freeFunders.length > 1 ? ' (for one campaign)' : ''}
          <select
            value={funder ? funderId : ''}
            onChange={(e) => {
              setFunderId(e.target.value);
              setRefusal('');
            }}
          >
            <option value="">choose one</option>
            {funders.map((w) => (
              <option key={w.id} value={w.id}>
                {w.address}
                {unread(w) ? ' · balance not read' : ` · ${showUnits(w.hype, 18, 4)} HYPE`}
                {w.inCampaign ? ' · busy' : ''}
                {w.isSuperMain ? ' · super-main' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Days
          <input type="number" min="1" max={planLimits ? planLimits.days[1] : 90} value={form.days} onChange={set('days')} />
        </label>
        <label>
          Per day, min
          <input type="number" min="1" max={planLimits ? planLimits.perDay[1] : 200} value={form.perDayMin} onChange={set('perDayMin')} />
        </label>
        <label>
          Per day, max
          <input type="number" min="1" max={planLimits ? planLimits.perDay[1] : 200} value={form.perDayMax} onChange={set('perDayMax')} />
        </label>
        <label>
          Seed wallets in this campaign
          <input
            type="number"
            min="1"
            max={free.length || 1}
            placeholder={`all ${free.length} free`}
            value={seedCount}
            onChange={(e) => {
              setSeedCount(e.target.value);
              setPreview(null);
            }}
          />
        </label>
        <label>
          Amount min (HYPE)
          <input inputMode="decimal" value={form.amountMin} onChange={set('amountMin')} />
        </label>
        <label>
          Amount max (HYPE)
          <input inputMode="decimal" value={form.amountMax} onChange={set('amountMax')} />
        </label>
        <label>
          Gap min
          <span className="row">
            <input type="number" min="1" value={form.gapMin} onChange={set('gapMin')} />
            <select value={form.gapMinUnit} onChange={set('gapMinUnit')} aria-label="gap minimum unit">
              <option value="min">minutes</option>
              <option value="h">hours</option>
            </select>
          </span>
        </label>
        <label>
          Gap max
          <span className="row">
            <input type="number" min="1" value={form.gapMax} onChange={set('gapMax')} />
            <select value={form.gapMaxUnit} onChange={set('gapMaxUnit')} aria-label="gap maximum unit">
              <option value="min">minutes</option>
              <option value="h">hours</option>
            </select>
          </span>
        </label>
      </div>
      <p className="hint">
        A campaign of this shape holds {Number.isFinite(floor) && Number.isFinite(ceiling) ? `${floor} to ${ceiling}` : 'a number of'} seed wallets
        (days x per day). The daily count wins over the gap: a day's sends must fit inside the day, so with many wallets a
        day the top of the gap range is not drawn. Amounts are drawn to six decimals so no two wallets share a figure.
      </p>
      {problem && <p className="hint">Not ready to preview: {problem}.</p>}

      <div className="row">
        <Busy className="btn-primary" busy={busy === 'preview'} disabled={!planDefaults || Boolean(problem) || chosenSeeds.length === 0 || Boolean(busy)} onClick={runPreview}>
          Preview
        </Busy>
        <Busy className={freeFunders.length > 1 ? 'ghost' : undefined} busy={busy === 'start'} disabled={!ready || Boolean(busy)} onClick={() => setArming(true)}>
          Start one campaign
        </Busy>
        {freeFunders.length > 1 && (
          <Busy
            busy={busy === 'batch'}
            disabled={!planDefaults || Boolean(problem) || free.length === 0 || Boolean(busy)}
            onClick={() => {
              if (seedsPer === '') setSeedsPer(String(Math.max(1, Number.isFinite(floor) ? floor : 1)));
              setBatching(true);
            }}
          >
            Start on {chosenFunders.length} funders
          </Busy>
        )}
        <span className="hint">
          {seeds.length === 0
            ? 'generate seed wallets in step 2 first'
            : free.length === 0
              ? 'every seed wallet is claimed by a campaign or withdrawn: generate more in step 2'
              : `${plural(free.length, 'free seed wallet')}${claimed ? `, ${claimed} already claimed` : ''}`}
        </span>
      </div>
      {!ready && feasible && (
        <p className="hint">{!form.name.trim() ? 'Name the campaign to start it.' : !funder ? 'Choose the funding wallet that pays for it.' : ''}</p>
      )}

      {unprotected > 0 && (
        <div className="notice warn">
          <h3>
            {unprotected} of the {chosenSeeds.length} seed wallets have no key backup
          </h3>
          <ul>
            <li>A campaign is refused until every wallet in its plan has been exported. Export the keys in step 2 first.</li>
          </ul>
        </div>
      )}

      {refusal && (
        <div className="notice danger" role="alert">
          <h3>The campaign was refused</h3>
          <ul>
            <li>{refusal}</li>
          </ul>
        </div>
      )}

      {preview && !feasible && (
        <div className="notice warn">
          <h3>This plan does not fit</h3>
          <ul>
            <li>{(preview.feasible && preview.feasible.reason) || 'the server gave no reason'}</li>
            {preview.feasible && preview.feasible.min !== undefined && (
              <li>
                {plural(preview.walletIds.length, 'seed wallet')} in the plan; this shape holds {preview.feasible.min} to {preview.feasible.max}.
              </li>
            )}
          </ul>
        </div>
      )}

      {feasible && (
        <>
          <div className="stats">
            <div className="stat">
              <span>Seed wallets</span>
              <b>{preview.count}</b>
              <span className="stat-of">over {plural(preview.params.days, 'day')}</span>
            </div>
            <div className="stat">
              <span>Reaching the wallets</span>
              <b>{showUnits(preview.totalWei)}</b>
              <span className="stat-of">HYPE</span>
            </div>
            <div className="stat">
              <span>Cost to the funding wallet</span>
              <b>{cost ? showUnits(cost.totalWei) : '—'}</b>
              <span className="stat-of">HYPE</span>
            </div>
            <div className="stat">
              <span>First to last send</span>
              <b>{clock(preview.firstDueAt) || '—'}</b>
              <span className="stat-of">until {clock(preview.lastDueAt) || '—'}</span>
            </div>
          </div>
          {cost && (
            <p className="hint">
              Cost: {showUnits(cost.depositsWei)} HYPE to the wallets, {showUnits(cost.feesWei)} Relay fees, {showUnits(cost.gasWei)} gas.
              The funding wallet is checked against the total before the campaign may start. Gaps of {gapText(preview.params.gapMinMs)} to{' '}
              {gapText(preview.params.gapMaxMs)}.
            </p>
          )}
          <div className="table-scroll scroll-y" style={{ maxHeight: 320, overflowY: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Day</th>
                  <th className="num">Seed wallets</th>
                  <th className="num">HYPE</th>
                </tr>
              </thead>
              <tbody>
                {preview.byDay.map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td className="num">{d.count}</td>
                    <td className="num">{showUnits(d.totalWei)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {batchOut && (
        <div className={`notice ${batchOut.failed.length ? 'danger' : ''}`}>
          <h3>
            {plural(batchOut.started.length, 'campaign')} started
            {batchOut.failed.length ? ` · ${batchOut.failed.length} refused` : ''}
          </h3>
          <ul>
            {batchOut.failed.map((f) => (
              <li key={f.funderId}>
                {f.address}: {f.error}
              </li>
            ))}
            <li>{plural(batchOut.unusedSeeds, 'seed wallet')} still unclaimed.</li>
          </ul>
        </div>
      )}

      <Modal
        open={arming && Boolean(preview)}
        title="Start this campaign?"
        question={null}
        confirmLabel={dryRun ? 'Start (dry run)' : 'Start campaign'}
        onConfirm={() => {
          setArming(false);
          startOne();
        }}
        onCancel={() => setArming(false)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: it funds nothing, and still claims these seed wallets for good</h3>
          </div>
        )}
        {preview && (
          <div className="modal-facts">
            <Fact label="Name">{form.name.trim()}</Fact>
            <Fact label="Funding wallet" mono>
              {funder ? funder.address : ''}
            </Fact>
            <Fact label="Seed wallets">{preview.count}</Fact>
            <Fact label="Over">{plural(preview.params.days, 'day')}</Fact>
            <Fact label="Each receives">
              {preview.params.amountMin} to {preview.params.amountMax} HYPE
            </Fact>
            <Fact label="Costs about">{cost ? `${showUnits(cost.totalWei)} HYPE` : '—'}</Fact>
            {runningCount > 0 && <Fact label="Already running">{plural(runningCount, 'campaign')}</Fact>}
          </div>
        )}
        <p>
          Once started it runs unattended, across restarts, until every seed wallet has been funded or given up on. It can
          be paused and resumed in step 4; cancelling is final.
        </p>
        {!dryRun && <p>It sends real HYPE through Relay to every seed wallet in the plan.</p>}
      </Modal>

      <Modal
        open={batching}
        title={`Start ${plural(batchCampaigns, 'campaign')}, one per funding wallet?`}
        question={null}
        confirmLabel={dryRun ? `Start ${batchCampaigns} (dry run)` : `Start ${plural(batchCampaigns, 'campaign')}`}
        confirmDisabled={batchCampaigns < 1 || !batchFits}
        onConfirm={() => {
          setBatching(false);
          startBatch();
        }}
        onCancel={() => setBatching(false)}
      >
        {dryRun && (
          <div className="notice">
            <h3>DRY RUN: they fund nothing, and still claim their seed wallets for good</h3>
          </div>
        )}
        <label className="modal-type">
          Seed wallets per funding wallet
          <input data-autofocus type="number" min="1" value={seedsPer} onChange={(e) => setSeedsPer(e.target.value)} />
        </label>
        <div className="modal-facts">
          <Fact label="Free seed wallets">{free.length}</Fact>
          <Fact label="Each campaign">
            {form.days} day(s), {form.perDayMin} to {form.perDayMax} a day
          </Fact>
          <Fact label="Each campaign holds">{batchFits ? plural(perFunder, 'seed wallet') : `${floor} to ${ceiling} required`}</Fact>
          <Fact label="Funding wallets used">
            {batchCampaigns} of {chosenFunders.length} ticked
          </Fact>
        </div>
        <p>
          {batchCampaigns < 1
            ? chosenFunders.length === 0
              ? 'No funding wallet is ticked.'
              : `Not enough free seed wallets: ${free.length} free, ${perFunder} needed for one funding wallet. Generate more in step 2.`
            : !batchFits
              ? `${perFunder} per funding wallet does not fit this shape: each campaign must hold ${floor} to ${ceiling}. Change the count here, or the days and per-day counts on the form.`
              : batchCampaigns < chosenFunders.length
                ? `Only ${batchCampaigns} of the ${chosenFunders.length} ticked funding wallets get a campaign: ${free.length} free seed wallets at ${perFunder} each do not reach the rest.`
                : `${batchCampaigns * perFunder} seed wallets go to ${plural(batchCampaigns, 'funding wallet')}, ${perFunder} each. Every campaign has its own schedule. A funding wallet short of HYPE is refused on its own and the others still start.`}
        </p>
        <div className="row">
          <span className="hint">Funding wallets</span>
          <button type="button" className="link" onClick={() => setPicked(freeFunders.map((w) => w.id))}>
            all
          </button>
          <button type="button" className="link" onClick={() => setPicked(null)}>
            all but super-mains and split sources
          </button>
          <button type="button" className="link" onClick={() => setPicked([])}>
            none
          </button>
        </div>
        <div className="table-scroll scroll-y" style={{ maxHeight: 220, overflowY: 'auto' }}>
          <table className="wallet-list">
            <tbody>
              {freeFunders.map((w) => (
                <tr key={w.id}>
                  <td>
                    <input type="checkbox" checked={chosenFunders.some((x) => x.id === w.id)} aria-label={`use ${w.address}`} onChange={() => toggle(w.id)} />
                  </td>
                  <td className="addr">
                    {w.address}
                    {w.isSuperMain && <span className="hint"> · super-main</span>}
                    {w.isSplitSource && <span className="hint"> · split source</span>}
                  </td>
                  <td>{unread(w) ? <span className="hint">not read</span> : <span className="bal">{showUnits(w.hype)} HYPE</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
    </Step>
  );
}
