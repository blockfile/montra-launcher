import { useCallback, useEffect, useMemo, useState } from 'react';
import { notify } from '../api.js';
import * as season from './api.js';
import FundingPanel from './FundingPanel.jsx';
import SeedPanel from './SeedPanel.jsx';
import PlanPanel from './PlanPanel.jsx';
import CampaignsPanel from './CampaignsPanel.jsx';
import SweepFundersPanel from './SweepFundersPanel.jsx';
import { plural } from './time.js';

const CAMPAIGNS_MS = 15_000;
const WALLETS_MS = 60_000;
const EMPTY = { funders: [], seeds: [], planDefaults: null, planLimits: null, minHours: 24, dryRun: false };

// The readout is the toast: strings only. A refusal was already announced by the api client.
function report(message) {
  if (typeof message === 'string' && message) notify(message, 'ok');
}

/**
 * The Season tab, whole: wallet seasoning.
 *
 * Funding wallets drip HYPE through Relay into fresh seed wallets over days; the seed
 * wallets age; the Launch and Transfer tabs claim the aged ones. This tab never buys,
 * sells or touches a token. It funds, ages, hands off and sweeps.
 *
 * It owns its own state and shares none with the Launch and Transfer page. It is mounted
 * once and only hidden, so a running sweep job's poll survives a tab switch.
 *
 *   hidden       the tab is not the open one
 *   credential   changes when the API key does: what was read belongs to the old key
 *   onSteps      reports the five steps (with their state) for the sidebar
 */
export default function SeasonPage({ hidden, health, credential, onSteps }) {
  const [data, setData] = useState(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState('');
  const [campaigns, setCampaigns] = useState([]);
  const [graduated, setGraduated] = useState([]);

  const explorer = (health && health.explorer) || '';

  const loadWallets = useCallback(async () => {
    try {
      const out = await season.wallets();
      setData({
        funders: out.funders || [],
        seeds: out.seeds || [],
        planDefaults: out.planDefaults || null,
        planLimits: out.planLimits || null,
        minHours: Number(out.minHours ?? 24),
        dryRun: Boolean(out.dryRun),
      });
      setReadError('');
      setLoaded(true);
      return out;
    } catch (err) {
      // Kept on the page, not toasted: a background read of a tab left open for weeks must not nag.
      setReadError(err.message);
      setLoaded(true);
      throw err;
    }
  }, []);

  const loadCampaigns = useCallback(async () => {
    try {
      const out = await season.campaigns();
      setCampaigns(out.campaigns || []);
    } catch {
      // The next poll answers.
    }
  }, []);

  const loadSeasoned = useCallback(async () => {
    try {
      const out = await season.seasoned();
      setGraduated(out.graduated || []);
    } catch {
      // The record is history; the next read answers.
    }
  }, []);

  // Read everything when the key changes and whenever the tab is opened: the Launch and
  // Transfer tabs claim seed wallets while this one is hidden.
  useEffect(() => {
    if (hidden) return;
    loadWallets().catch(() => {});
    loadCampaigns();
    loadSeasoned();
  }, [hidden, credential, loadWallets, loadCampaigns, loadSeasoned]);

  const running = campaigns.some((c) => c.status === 'running');

  // FIFTEEN SECONDS, AND ONLY WHILE SOMETHING IS RUNNING. A campaign sends about once an
  // hour and this tab may be left open for weeks. When nothing runs nothing changes on its own.
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(loadCampaigns, CAMPAIGNS_MS);
    return () => clearInterval(t);
  }, [running, loadCampaigns]);

  // The wallets move too (a funding wallet's balance falls with every send, seed wallets
  // become funded), but a minute is fast enough, and this read costs a balance call per funder.
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => loadWallets().catch(() => {}), WALLETS_MS);
    return () => clearInterval(t);
  }, [running, loadWallets]);

  const reloadAll = useCallback(async () => {
    await loadCampaigns();
    await loadWallets();
  }, [loadCampaigns, loadWallets]);

  const { funders, seeds } = data;
  const unprotected = seeds.filter((w) => !w.backedUp).length;
  const runningCount = campaigns.filter((c) => c.status === 'running').length;
  const haltedCount = campaigns.filter((c) => c.status === 'halted').length;
  const anyComplete = campaigns.some((c) => c.status === 'complete');

  // The order of work. Exactly one step is `now`: the first that is not done and whose
  // predecessor is. `later` is a statement about order, never a permission.
  const steps = useMemo(() => {
    const plan = [
      {
        key: 'funding',
        title: 'Funding wallets',
        done: funders.length > 0,
        detail: funders.length ? `${plural(funders.length, 'funding wallet')}, one campaign each at a time` : 'they pay for campaigns and do nothing else',
      },
      {
        key: 'seeds',
        title: 'Seed wallets',
        // Not done merely because wallets exist: the key export is what makes funding them survivable.
        done: seeds.length > 0 && unprotected === 0,
        detail: !seeds.length ? 'the fresh wallets a campaign funds' : unprotected ? `${plural(seeds.length, 'seed wallet')}, ${unprotected} with no key backup` : `${plural(seeds.length, 'seed wallet')}, every key backed up`,
      },
      {
        key: 'plan',
        title: 'Plan a campaign',
        done: campaigns.length > 0,
        detail: campaigns.length ? `${plural(campaigns.length, 'campaign')} planned` : 'how many days, how many a day, how much each',
      },
      {
        key: 'watch',
        title: 'Watch',
        done: anyComplete,
        detail: haltedCount ? `${plural(haltedCount, 'campaign')} halted` : runningCount ? `${plural(runningCount, 'campaign')} running` : 'days, unattended, across restarts',
      },
      {
        key: 'sweep',
        title: 'Sweep funders to a super-main',
        // Optional and repeatable: an empty set of funding wallets is both "swept" and "never run".
        done: false,
        detail: 'what is left in the funding wallets, to one super-main',
      },
    ];
    let previous = null;
    let claimed = false;
    return plan.map((s, i) => {
      const blocked = previous !== null && !plan[previous].done;
      let state = 'later';
      if (s.done) state = 'done';
      else if (!blocked && !claimed) {
        state = 'now';
        claimed = true;
      }
      const wait = state === 'later' && blocked ? `Waits on step ${previous + 1}: ${plan[previous].title.toLowerCase()} first.` : null;
      previous = s.done ? null : i;
      return { key: s.key, n: i + 1, id: `season-step-${i + 1}`, title: s.title, detail: s.detail, state, wait };
    });
  }, [funders.length, seeds.length, unprotected, campaigns.length, anyComplete, haltedCount, runningCount]);

  useEffect(() => {
    if (onSteps) onSteps(steps);
  }, [onSteps, steps]);

  const step = (key, last = false) => {
    const s = steps.find((x) => x.key === key);
    return { n: s.n, id: s.id, title: s.title, state: s.state, wait: s.wait, last };
  };

  return (
    <div className="sequence" hidden={hidden}>
      {!loaded && <p className="hint">loading the Season tab's wallets…</p>}
      {readError && (
        <div className="notice danger">
          <h3>The Season tab's wallets could not be read</h3>
          <ul>
            <li>{readError}</li>
          </ul>
        </div>
      )}
      {haltedCount > 0 && (
        <div className="notice danger" role="alert">
          <h3>
            {plural(haltedCount, 'campaign')} halted
          </h3>
          <ul>
            <li>A halted campaign sends nothing until it is resumed. The reason is on its card in step 4.</li>
          </ul>
        </div>
      )}

      <div>
        <FundingPanel
          step={step('funding')}
          funders={funders}
          seeds={seeds}
          planDefaults={data.planDefaults}
          planLimits={data.planLimits}
          dryRun={data.dryRun}
          explorer={explorer}
          reload={loadWallets}
          reloadCampaigns={loadCampaigns}
          report={report}
        />
      </div>
      <div>
        <SeedPanel
          step={step('seeds')}
          seeds={seeds}
          funders={funders}
          minHours={data.minHours}
          graduated={graduated}
          explorer={explorer}
          reload={loadWallets}
          reloadSeasoned={loadSeasoned}
          report={report}
        />
      </div>
      <div>
        <PlanPanel
          step={step('plan')}
          funders={funders}
          seeds={seeds}
          campaigns={campaigns}
          planDefaults={data.planDefaults}
          planLimits={data.planLimits}
          dryRun={data.dryRun}
          reload={reloadAll}
          report={report}
        />
      </div>
      <div>
        <CampaignsPanel step={step('watch')} campaigns={campaigns} explorer={explorer} reload={reloadAll} report={report} />
      </div>
      <div>
        <SweepFundersPanel step={step('sweep', true)} funders={funders} dryRun={data.dryRun} explorer={explorer} reload={loadWallets} report={report} />
      </div>
    </div>
  );
}
