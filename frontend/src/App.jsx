import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LazyMotion, MotionConfig, domAnimation } from 'framer-motion';
import { LuRocket, LuArrowRightLeft, LuSprout } from 'react-icons/lu';
import ThemeToggle from './ThemeToggle.jsx';
import * as api from './api.js';
import { getApiKey, setApiKey } from './api.js';
import { shortAddress } from './format.js';
import Toaster from './components/Toaster.jsx';
import ConsolePage from './pages/ConsolePage.jsx';
import SeasonPage from './season/SeasonPage.jsx';
import StepNav from './components/StepNav.jsx';
import { currentStep, stepModel } from './lib/consoleSteps.js';

const PAGE_TITLE = { transfer: 'Transfer', launch: 'Launch', season: 'Season' };
const PAGE_SUB = {
  launch: 'the whole run: wallets, funding, launch, sell and sweep',
  transfer: 'send from one source to many destinations, and sweep back',
  season: 'fund fresh seed wallets slowly through Relay, let them age, hand them to the other tabs',
};
const PAGES = new Set(Object.keys(PAGE_TITLE));
const PAGE_KEY = 'montra-launcher.page';
const HEALTH_MS = 15000;

// The native gas token's "address" in Montra's quote list: the zero address.
export const HYPE = '0x0000000000000000000000000000000000000000';

// Launch is the whole procedure and first in the sidebar, so it is where a
// first visit opens; a saved Transfer or Season is still honoured.
function savedPage() {
  try {
    const saved = localStorage.getItem(PAGE_KEY);
    return PAGES.has(saved) ? saved : 'launch';
  } catch {
    return 'launch';
  }
}

/**
 * The animation feature set, declared once for the whole console.
 *
 * LazyMotion is strict, so every `m` component takes its features from here.
 * domAnimation is enough: the only motion left is the two `m.span`s in
 * Step.jsx, the done-flash (a keyframe started through useAnimationControls)
 * and the rail fill (a scaleY). Neither uses layout animation or drag, which
 * are what domMax adds. Everything on the page is legible without a single
 * frame of movement; reducedMotion="user" stops the transforms (the rail fill)
 * when the operating system asks, and leaves only the brief done-flash fade.
 */
const animation = domAnimation;

export default function App() {
  const [page, setPageState] = useState(savedPage);
  // Launch and Transfer are two views of one page. While Season is open that page is
  // hidden, and keeps showing whichever of the two was open last.
  const [consoleView, setConsoleView] = useState(() => (page === 'season' ? 'launch' : page));
  // The Season tab's own five steps, reported up by its page for the sidebar.
  const [seasonSteps, setSeasonSteps] = useState([]);
  const seasonCurrent = (seasonSteps.find((s) => s.state === 'now') || {}).key;
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [menu, setMenu] = useState(null);
  const [quote, setQuote] = useState(HYPE);
  const [key, setKey] = useState(getApiKey);
  const [facts, setFacts] = useState({ hasDev: false, walletCount: 0, funded: false, launched: false, hasToken: false });
  // Always the launch model: the rows are the Launch flow's contents.
  const navSteps = useMemo(() => stepModel('launch', facts), [facts]);
  // Several rows can be `now`; exactly one is the step you are on.
  const current = currentStep(facts);

  // Both tabs scroll the one .content, so a deep Launch scroll would land
  // Transfer clamped to its bottom. Each tab's position is kept here, taken as
  // the tab is left and put back before paint on return; a tab never visited
  // opens at the top.
  const contentRef = useRef(null);
  const scrolls = useRef({});
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = scrolls.current[page] || 0;
  }, [page]);

  const setPage = (p) => {
    if (contentRef.current) scrolls.current[page] = contentRef.current.scrollTop;
    setPageState(p);
    if (p !== 'season') setConsoleView(p);
    try {
      localStorage.setItem(PAGE_KEY, p);
    } catch {
      // Storage can be disabled; the page just resets on reload.
    }
  };

  // The health banner re-reads every 15 s, so it follows Montra's RPC state and
  // the DRY RUN flag without a reload. A failed read says so rather than going stale.
  const loadHealth = useCallback(async () => {
    try {
      setHealth(await api.health());
      setHealthError('');
    } catch (err) {
      setHealthError(err.message);
    }
  }, []);
  useEffect(() => {
    loadHealth();
    const t = setInterval(loadHealth, HEALTH_MS);
    return () => clearInterval(t);
  }, [loadHealth, key]);

  // The menu (quote assets, tiers, windows, rows) is loaded once, and again if
  // that failed and the key changed.
  useEffect(() => {
    let cancelled = false;
    api
      .menu()
      .then((m) => {
        if (!cancelled) setMenu(m);
      })
      .catch(() => {
        if (!cancelled) setMenu(null);
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const dryRun = Boolean(health && health.dryRun);
  const live = Boolean(health && !health.dryRun);
  const rpc = health && health.rpc;
  const rpcDown = Boolean(rpc && (rpc.ok === false || rpc.reason));
  const needsKey = Boolean(health && health.apiKeyRequired);
  const factory = health && health.addresses && health.addresses.factory;

  const common = { health, menu, quote, setQuote, dryRun, live };

  return (
    // reducedMotion="user" hands the whole question to the operating system.
    // `strict` refuses the full motion component outright, so the heavy import
    // cannot creep back in unnoticed.
    <LazyMotion features={animation} strict>
      <MotionConfig reducedMotion="user">
        <Toaster />
        <div className={`app-shell ${live ? 'is-live' : ''}`}>
          <aside className="side">
            <div className="side-brand">
              <span className="glyph">m</span>
              <span className="word">
                montra<b>·</b>launcher
              </span>
            </div>
            <nav className="side-nav" aria-label="Pages">
              <div className="side-label">Pages</div>
              <button
                type="button"
                className={page === 'launch' ? 'side-item is-on' : 'side-item'}
                onClick={() => setPage('launch')}
              >
                <LuRocket size={16} aria-hidden="true" />
                Launch
              </button>
              {/* The steps belong to the Launch flow, so they appear only while it is
                  the open tab: on Transfer there is no sequence to be in the middle of. */}
              {page === 'launch' && <StepNav steps={navSteps} current={current} />}
              <button
                type="button"
                className={page === 'transfer' ? 'side-item is-on' : 'side-item'}
                onClick={() => setPage('transfer')}
              >
                <LuArrowRightLeft size={16} aria-hidden="true" />
                Transfer
              </button>
              <button
                type="button"
                className={page === 'season' ? 'side-item is-on' : 'side-item'}
                onClick={() => setPage('season')}
              >
                <LuSprout size={16} aria-hidden="true" />
                Season
              </button>
              {page === 'season' && <StepNav steps={seasonSteps} current={seasonCurrent} label="The order of work on the Season tab" />}
            </nav>
            <div className="side-foot">
              <ThemeToggle />
            </div>
          </aside>

          {/* The health banner: the mode, the chain, the RPC route, the registry. */}
          <header className="topbar">
            <div className="topbar-title">
              {PAGE_TITLE[page]}
              <span className="sub">{PAGE_SUB[page]}</span>
            </div>

            <span className="spacer" />

            {health && (
              <span className="chip">
                <span className="chip-dot ok" />
                <span className="k">chain</span>
                <b className="v">Elysium {health.chainId}</b>
              </span>
            )}
            {rpc && rpc.route && (
              <span className="chip" title="the route Montra's RPC reports for sends">
                <span className="k">route</span>
                <b className="v">{rpc.route}</b>
              </span>
            )}
            {factory && (
              <span className="chip" title={`Montra factory ${factory}`}>
                <span className="k">factory</span>
                <b className="v">{shortAddress(factory)}</b>
              </span>
            )}
            {health && health.multiUser && (
              <span className="chip">
                <span className="k">signed in</span>
                <b className="v">{health.user || 'nobody'}</b>
              </span>
            )}

            <div
              className={`mode-chip ${live ? 'is-live' : ''}`}
              title={dryRun ? 'nothing is broadcast' : undefined}
            >
              {!health ? 'connecting' : live ? 'live' : 'DRY RUN'}
            </div>

            {needsKey && (
              <>
                <input
                  type="password"
                  placeholder="API key"
                  autoComplete="off"
                  value={key}
                  onChange={(e) => {
                    setKey(e.target.value);
                    setApiKey(e.target.value);
                  }}
                />
                {/* A key that survives a refresh needs a way out that is not
                    "close every tab": a shared screen is the usual reason. */}
                {key && (
                  <button
                    className="link"
                    title="clear the key from this tab"
                    onClick={() => {
                      setKey('');
                      setApiKey('');
                    }}
                  >
                    forget
                  </button>
                )}
              </>
            )}

            {health && health.multiUser && !health.user && (
              <div className="hint">
                not signed in — nginx may be swallowing the key field; ask whoever runs this deployment to check the
                login map
              </div>
            )}
          </header>

          <div className="content" ref={contentRef}>
            <main>
              {healthError && !health && (
                <div className="notice danger">
                  <h3>The console cannot reach the backend</h3>
                  <ul>
                    <li>{healthError}</li>
                  </ul>
                </div>
              )}
              {dryRun && (
                <div className="notice">
                  <h3>DRY RUN</h3>
                  <ul>
                    <li>Nothing is broadcast. Plans, previews and job records are real; no transaction leaves the server.</li>
                  </ul>
                </div>
              )}
              {rpcDown && (
                <div className="notice warn" role="alert">
                  <h3>Sends are blocked</h3>
                  <ul>
                    <li>
                      Montra RPC is not accepting sends: {(rpc.reason || 'sends disabled').toString()}. This is Montra's
                      side, not the console's.
                    </li>
                  </ul>
                </div>
              )}
              {/* One page, mounted once: the tab only toggles `hidden`, so form
                  state and a running job's poll survive a switch. */}
              <ConsolePage view={consoleView} hidden={page === 'season'} onFacts={setFacts} {...common} />
              {/* The Season tab: its own page and its own state, mounted once and hidden like the other. */}
              <SeasonPage
                hidden={page !== 'season'}
                health={health}
                credential={`${key}|${(health && health.user) || ''}`}
                onSteps={setSeasonSteps}
              />
            </main>
          </div>

          <footer className="statusbar">
            {health && (
              <span>
                <span className="k">chain</span>
                <b>Elysium {health.chainId}</b>
              </span>
            )}
            {health && health.multiUser && (
              <span>
                <span className="k">user</span>
                <b>{health.user || 'nobody'}</b>
              </span>
            )}
            <span className="spacer" />
            <span className={!health ? '' : live ? 'live' : 'ok'}>
              {!health ? 'connecting…' : live ? 'live · spends real funds' : 'dry run · broadcasts nothing'}
            </span>
          </footer>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
