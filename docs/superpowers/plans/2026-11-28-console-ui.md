# Console UI rework — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge the Transfer and Launch tabs into one unbroken 7-step flow with a
money-only Transfer view, and restyle the console on Inter + JetBrains Mono with
more generous spacing and rounded corners.

**Architecture:** One `ConsolePage` mounts every panel exactly once; the active
tab toggles `hidden` on the panels that do not belong to it, so fund and sweep
are literally the same component instance on both tabs. A pure
`src/lib/consoleSteps.js` owns the step order, each step's derived state and the
per-view visibility, and both the sidebar nav and the page read it. The visual
change is made at the CSS token level first, then by classifying every `font:`
call site as words (Inter) or machine values (JetBrains Mono).

**Tech Stack:** React 19, Vite 8, framer-motion (`m` + LazyMotion), plain CSS
with custom properties, `node --test` for unit tests. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-console-ui-design.md`

## Global Constraints

- **No backend change.** This plan touches `frontend/` only. Backend tests
  (594) must still pass untouched.
- **No new dependency.** Inter and JetBrains Mono are already vendored by
  `@fontsource` and imported in `src/main.jsx`.
- **No Relay, no indirect funding.** Funding stays direct dev-wallet → bundle
  wallet. Do not add, port or stub any Relay path.
- **A `later` step is never disabled.** Grey ink and a "waits on …" line only;
  every control inside stays live.
- **`hidden` must not unmount.** A panel hidden by a tab switch keeps its state
  and keeps polling its job.
- **Both themes.** Every change must hold in dark and in light
  (`html[data-theme="light"]`). Light is the one that breaks on weight changes.
- **Pure modules carry the tests.** `src/lib/*.js` is CommonJS-free ESM, no
  React, no DOM, and is where unit tests go. There is no DOM testing library in
  this project — do not add one.
- **Frontend tests run with** `npm test --workspace frontend`
  (`node --test "src/**/*.test.js"`). Build with `npm run build --workspace frontend`.
- **Commit after each task**, with a message in the repo's existing voice
  (lower-case `type: subject`, a body that says why).
- Existing frontend tests: **56 passing**. Never let that number fall.

---

### Task 1: The step model

**Files:**
- Create: `frontend/src/lib/consoleSteps.js`
- Test: `frontend/src/lib/consoleSteps.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `STEPS`, `stepState(key, facts)`, `visibleSteps(view)`,
  `stepModel(view, facts)`, `VIEWS`. Tasks 2, 3 and 4 import these.

The order of work, each step's derived state, and which view shows it. Pure: no
React, no DOM. This is the single source both the sidebar nav and the page read,
so the nav can never disagree with the page.

- [ ] **Step 1: Write the failing test**

Create `frontend/src/lib/consoleSteps.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, VIEWS, stepState, visibleSteps, stepModel } from './consoleSteps.js';

const NONE = { hasDev: false, walletCount: 0, launched: false, hasToken: false };

test('the order of work is the seven steps, numbered 1..7', () => {
  assert.deepEqual(
    STEPS.map((s) => s.key),
    ['dev', 'wallets', 'fund', 'launch', 'result', 'sell', 'sweep']
  );
  assert.deepEqual(STEPS.map((s) => s.n), [1, 2, 3, 4, 5, 6, 7]);
  for (const s of STEPS) {
    assert.equal(s.id, `step-${s.key}`);
    assert.ok(s.title && s.detail, `${s.key} needs a title and a detail`);
  }
});

test('the transfer view is exactly fund and sweep, in that order', () => {
  assert.deepEqual(visibleSteps('transfer').map((s) => s.key), ['fund', 'sweep']);
});

test('the launch view is every step, in the order of work', () => {
  assert.deepEqual(visibleSteps('launch').map((s) => s.key), STEPS.map((s) => s.key));
});

test('an unknown view shows nothing rather than guessing', () => {
  assert.deepEqual(visibleSteps('nonsense'), []);
});

test('with nothing done, step 1 is now and the rest are later', () => {
  assert.equal(stepState('dev', NONE), 'now');
  for (const key of ['wallets', 'fund', 'launch', 'result', 'sell', 'sweep']) {
    assert.equal(stepState(key, NONE), 'later', key);
  }
});

test('a dev wallet completes step 1 and opens step 2', () => {
  const f = { ...NONE, hasDev: true };
  assert.equal(stepState('dev', f), 'done');
  assert.equal(stepState('wallets', f), 'now');
  assert.equal(stepState('fund', f), 'later');
});

test('bundle wallets complete step 2 and open funding', () => {
  const f = { ...NONE, hasDev: true, walletCount: 5 };
  assert.equal(stepState('wallets', f), 'done');
  assert.equal(stepState('fund', f), 'now');
});

test('funding is never "done": it can always be run again', () => {
  const f = { hasDev: true, walletCount: 5, launched: true, hasToken: true };
  assert.notEqual(stepState('fund', f), 'done');
  assert.notEqual(stepState('sweep', f), 'done');
});

test('a landed launch completes step 4 and opens the result', () => {
  const f = { hasDev: true, walletCount: 5, launched: true, hasToken: false };
  assert.equal(stepState('launch', f), 'done');
  assert.equal(stepState('result', f), 'now');
});

test('a token opens selling and sweeping', () => {
  const f = { hasDev: true, walletCount: 5, launched: true, hasToken: true };
  assert.equal(stepState('sell', f), 'now');
  assert.equal(stepState('sweep', f), 'now');
});

test('an unknown step key is "later", never a crash', () => {
  assert.equal(stepState('nope', NONE), 'later');
});

test('stepModel carries the state onto each visible step', () => {
  const model = stepModel('launch', { ...NONE, hasDev: true });
  assert.equal(model.length, 7);
  assert.equal(model[0].state, 'done');
  assert.equal(model[1].state, 'now');
  assert.equal(model[0].title, STEPS[0].title);
});

test('stepModel on the transfer view numbers nothing', () => {
  const model = stepModel('transfer', { ...NONE, hasDev: true, walletCount: 3 });
  assert.deepEqual(model.map((s) => s.key), ['fund', 'sweep']);
});

test('VIEWS names both views', () => {
  assert.deepEqual([...VIEWS].sort(), ['launch', 'transfer']);
});
```

- [ ] **Step 2: Run it to watch it fail**

Run: `npm test --workspace frontend`
Expected: FAIL — `Cannot find module './consoleSteps.js'`.

- [ ] **Step 3: Write the module**

Create `frontend/src/lib/consoleSteps.js`:

```js
// The order of work, and what each step is waiting on.
//
// The console is a procedure: seven things, in one order, each of which spends
// money or destroys keys if taken out of turn. This module is the only place
// that order is written down, so the sidebar nav and the page cannot disagree
// about which step you are on.
//
// Pure by design — no React, no DOM — because it is the piece worth testing.

export const VIEWS = new Set(['launch', 'transfer']);

export const STEPS = [
  {
    key: 'dev',
    n: 1,
    id: 'step-dev',
    title: 'Dev wallet',
    detail: 'signs the launch and pays for everything',
    views: ['launch'],
  },
  {
    key: 'wallets',
    n: 2,
    id: 'step-wallets',
    title: 'Bundle wallets',
    detail: 'the wallets that buy after the launch lands',
    views: ['launch'],
  },
  {
    key: 'fund',
    n: 3,
    id: 'step-fund',
    title: 'Fund the wallets',
    detail: 'direct transfers from the dev wallet',
    views: ['launch', 'transfer'],
  },
  {
    key: 'launch',
    n: 4,
    id: 'step-launch',
    title: 'Launch',
    detail: 'the token, the first buy, then the wallet buys',
    views: ['launch'],
  },
  {
    key: 'result',
    n: 5,
    id: 'step-result',
    title: 'Result',
    detail: 'what landed, step by step',
    views: ['launch'],
  },
  {
    key: 'sell',
    n: 6,
    id: 'step-sell',
    title: 'Sell',
    detail: 'sell the position back to the quote',
    views: ['launch'],
  },
  {
    key: 'sweep',
    n: 7,
    id: 'step-sweep',
    title: 'Sweep back',
    detail: 'collect what is left into the dev wallet',
    views: ['launch', 'transfer'],
  },
];

const BY_KEY = new Map(STEPS.map((s) => [s.key, s]));

// What each step needs before it is worth doing. `done` means the thing this
// step produces exists — not that you may never do it again.
//
// Funding and the sweep are deliberately never `done`: both can be run any
// number of times, and marking them finished would lie about a wallet that
// still needs topping up.
const READY = {
  dev: () => true,
  wallets: (f) => f.hasDev,
  fund: (f) => f.hasDev && f.walletCount > 0,
  launch: (f) => f.hasDev,
  result: (f) => f.launched,
  sell: (f) => f.hasToken,
  sweep: (f) => f.hasDev && f.walletCount > 0,
};

const DONE = {
  dev: (f) => f.hasDev,
  wallets: (f) => f.walletCount > 0,
  fund: () => false,
  launch: (f) => f.launched,
  result: () => false,
  sell: () => false,
  sweep: () => false,
};

/**
 * `done` | `now` | `later` for one step.
 *
 * Presentation only. A `later` step is drawn grey and says what it waits on; it
 * is never disabled, because an operator who knows better than the sequence
 * must not be locked out of their own wallets by a presentation layer.
 */
export function stepState(key, facts = {}) {
  const f = {
    hasDev: Boolean(facts.hasDev),
    walletCount: Number(facts.walletCount) || 0,
    launched: Boolean(facts.launched),
    hasToken: Boolean(facts.hasToken),
  };
  if (!BY_KEY.has(key)) return 'later';
  if (DONE[key](f)) return 'done';
  return READY[key](f) ? 'now' : 'later';
}

/** The steps one view shows, in the order of work. An unknown view shows none. */
export function visibleSteps(view) {
  if (!VIEWS.has(view)) return [];
  return STEPS.filter((s) => s.views.includes(view));
}

/** The visible steps with their live state attached, for the nav and the page. */
export function stepModel(view, facts) {
  return visibleSteps(view).map((s) => ({ ...s, state: stepState(s.key, facts) }));
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace frontend`
Expected: PASS — 56 existing + 13 new.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/consoleSteps.js frontend/src/lib/consoleSteps.test.js
git commit -m "feat(ui): one step model for the nav and the page"
```

---

### Task 2: One page, two views

**Files:**
- Create: `frontend/src/pages/ConsolePage.jsx`
- Delete: `frontend/src/pages/TransferPage.jsx`, `frontend/src/pages/LaunchPage.jsx`
- Modify: `frontend/src/App.jsx`

**Interfaces:**
- Consumes: `stepModel`, `visibleSteps`, `STEPS` (Task 1); every existing panel
  component, unchanged in behaviour.
- Produces: `<ConsolePage view={'launch'|'transfer'} onFacts={fn} ...common />`.
  `onFacts` reports `{ hasDev, walletCount, launched, hasToken }` upward so the
  sidebar nav (Task 2) can show states.

This is the heart of the rework. Both current pages are deleted and their
contents merged into one component that mounts every panel **once**; the `view`
prop decides which are visible. Fund and sweep are therefore the same instance
on both tabs — one job, one poll, no synchronisation.

Read both current pages in full before starting:
`frontend/src/pages/TransferPage.jsx` (142 lines) and
`frontend/src/pages/LaunchPage.jsx` (133 lines). Everything they do must survive:
the wallet load, the token seeded from the latest launch, the launch job id in
`localStorage`, the history reload after a launch, the quote resolution.

- [ ] **Step 1: Write the page**

Create `frontend/src/pages/ConsolePage.jsx`. Requirements, each of which the
reviewer will check:

1. **One `useState` for wallets**, one `reload`, one effect — not two. It keeps
   `TransferPage`'s version (which also sets `loaded`).
2. **One `token` + `tokenSymbol`** pair, seeded from the latest launch exactly as
   `TransferPage` does today, and settable by `LaunchResult`'s `onToken` and by
   `SellPanel`/`WalletsPanel`.
3. **The launch job id** keeps `LaunchPage`'s `JOB_KEY` and its
   `loadId`/`saveId` behaviour, including the `onGone` wiring already in place.
4. **History** keeps `LaunchPage`'s `loadHistory`, the `setTimeout(loadHistory, 4000)`
   after a launch, and the seeding effect.
5. **Every panel is rendered exactly once**, each wrapped in a visibility div:

```jsx
  const show = (key) => visibleSteps(view).some((s) => s.key === key);
  const Only = ({ on, children }) => <div hidden={!on}>{children}</div>;
```

   Use a plain `<div hidden={…}>` wrapper, **not** conditional rendering —
   `{cond && <Panel/>}` would unmount the panel and lose its state and its job
   poll. This is the whole point of the design.

6. **The step prop** comes from the model, and carries no number on the transfer
   view:

```jsx
  const facts = { hasDev: Boolean(dev), walletCount: wallets.length, launched: Boolean(history.length), hasToken: isAddress(token) };
  const model = stepModel(view, facts);
  const byKey = new Map(model.map((s) => [s.key, s]));
  // On the transfer view two operations in no fixed order are not a procedure,
  // so the number is dropped and only the title and state remain.
  const step = (key, extra = {}) => {
    const s = byKey.get(key) || { ...STEPS.find((x) => x.key === key), state: 'later' };
    const numbered = view !== 'transfer';
    return {
      n: numbered ? s.n : null,
      // Step.jsx shows `label` as the eyebrow whenever n == null, defaulting to
      // "Readout". On the transfer view these are operations, not stations.
      label: numbered ? undefined : 'Transfer',
      id: s.id,
      title: s.title,
      state: s.state,
      ...extra,
    };
  };
```

   **No change to `Step.jsx` is needed.** It already renders `n == null` as a
   `.node-dot` with the `label` eyebrow in place of "Step N" — that is how
   `LaunchResult` is drawn today. Pass `label` and leave `Step.jsx` alone.

7. **`last`** on the final visible step of each view (`sweep` on both, as it
   happens) so the spine stops there.
8. **Report the facts upward** with `useEffect(() => onFacts(facts), [...])`,
   guarding against an infinite loop — pass primitive deps, not the object.
9. **The quote row moves into step 1.** Delete the floating `<div className="row">`
   quote picker from the top of the page and render it inside `DevWalletPanel`'s
   area; the simplest correct placement is as the first child of the step-1
   wrapper, above `DevWalletPanel`, still only on the launch view. On the
   transfer view the quote picker must still be reachable — render it above
   `BalancesPanel` there (Task 4 adds that panel; until then, above the fund
   step).
10. **Panel order in the DOM** is the Launch order from `STEPS`, with
    `BalancesPanel` (Task 4) before the fund step, and `RecentJobsPanel`,
    `HistoryPanel`, `ActivityPanel` after the last step.
11. `RecentJobsPanel` shows on both views; `HistoryPanel` and `ActivityPanel`
    only on launch.

- [ ] **Step 2: Rewire App**

In `frontend/src/App.jsx`:

```jsx
  const [facts, setFacts] = useState({ hasDev: false, walletCount: 0, launched: false, hasToken: false });
  const navSteps = useMemo(() => stepModel('launch', facts), [facts]);
```

and replace the two page divs with one page:

```jsx
              <ConsolePage view={page} onFacts={setFacts} {...common} />
```

`onFacts` must be stable (`useCallback` or the bare `setFacts`) so the effect in
step 8 does not loop.

Keep the `PAGE_TITLE` / subtitle in the topbar, updating the transfer subtitle to
`'move funds between the dev wallet and the bundle wallets'` and the launch one
to `'the whole run: wallets, funding, launch, sell and sweep'`.

- [ ] **Step 3: Delete the old pages**

```bash
git rm frontend/src/pages/TransferPage.jsx frontend/src/pages/LaunchPage.jsx
```

Grep for any remaining import of either and fix it.

- [ ] **Step 4: Verify**

Run: `npm test --workspace frontend && npm run build --workspace frontend`
Expected: 69 tests pass, build clean, no unresolved import.

- [ ] **Step 5: Commit**

```bash
git add -A frontend/src
git commit -m "feat(ui): one page, two views — the flow stops being cut in half"
```

---

### Task 3: The sidebar step nav

**Files:**
- Create: `frontend/src/components/StepNav.jsx`
- Modify: `frontend/src/App.jsx` (the `<nav className="side-nav">` block, lines ~113-131)
- Modify: `frontend/src/shell.css` (add the step-row rules after `.side-item.is-on`, ~line 199)

**Interfaces:**
- Consumes: `stepModel` from Task 1; the `Node` component already exported from
  `frontend/src/components/Step.jsx` (`export function Node({ n, state, small })`).
- Produces: `<StepNav steps={model} onJump={fn} />`. Task 3 supplies the model.

The seven steps listed under the Launch tab, each showing its state, each
scrolling to its panel.

- [ ] **Step 1: Write the component**

Create `frontend/src/components/StepNav.jsx`:

```jsx
import { Node } from './Step.jsx';

/**
 * The order of work, in the sidebar, under the tab it belongs to.
 *
 * It is a map, not a gate: clicking a step scrolls to it and nothing more. Every
 * step is reachable at any time, including the ones the sequence calls `later`,
 * because the sequence describes the usual order and not the only legal one.
 *
 * Scrolling honours the operating system's reduced-motion setting: a long smooth
 * scroll is exactly the kind of movement that setting exists to stop.
 */
export default function StepNav({ steps, label = 'The order of work' }) {
  if (!steps || !steps.length) return null;

  const jump = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <nav className="side-steps" aria-label={label}>
      {steps.map((s) => (
        <button
          key={s.key}
          type="button"
          className={`side-step is-${s.state}`}
          aria-current={s.state === 'now' ? 'step' : undefined}
          onClick={() => jump(s.id)}
          title={s.detail}
        >
          <Node n={s.n} state={s.state} small />
          <span className="side-step-t">{s.title}</span>
        </button>
      ))}
    </nav>
  );
}
```

- [ ] **Step 2: Wire it into the sidebar**

In `frontend/src/App.jsx`, the nav block currently reads:

```jsx
            <nav className="side-nav">
              <div className="side-label">Pages</div>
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
                className={page === 'launch' ? 'side-item is-on' : 'side-item'}
                onClick={() => setPage('launch')}
              >
                <LuRocket size={16} aria-hidden="true" />
                Launch
              </button>
            </nav>
```

Replace it with Launch first (it is the main flow), its steps beneath it, then
Transfer:

```jsx
            <nav className="side-nav">
              <div className="side-label">Pages</div>
              <button
                type="button"
                className={page === 'launch' ? 'side-item is-on' : 'side-item'}
                onClick={() => setPage('launch')}
              >
                <LuRocket size={16} aria-hidden="true" />
                Launch
              </button>
              {/* The steps belong to the Launch flow, so they appear only while
                  it is the open tab — on Transfer there is no sequence to be in
                  the middle of. */}
              {page === 'launch' && <StepNav steps={navSteps} />}
              <button
                type="button"
                className={page === 'transfer' ? 'side-item is-on' : 'side-item'}
                onClick={() => setPage('transfer')}
              >
                <LuArrowRightLeft size={16} aria-hidden="true" />
                Transfer
              </button>
            </nav>
```

Add the import `import StepNav from './components/StepNav.jsx';`.

`navSteps` already exists in `App` from Task 2:

```jsx
  const navSteps = useMemo(() => stepModel('launch', facts), [facts]);
```

It is always built for the **launch** view, never for `view`, because these rows
are the Launch flow's contents and are only rendered while Launch is open.

- [ ] **Step 3: Style it**

Append to `frontend/src/shell.css`, after the `.side-item.is-on` rule:

```css
/* THE STEPS, UNDER THE TAB THEY BELONG TO. Indented past the caret gutter so
   the eye reads them as contents of the Launch row rather than as siblings of
   it, and quieter than a tab: this is a map of one page, not a second page. */
.side-steps {
  display: flex;
  flex-direction: column;
  padding: var(--s1) 0 var(--s2);
}
.side-step {
  display: flex;
  align-items: center;
  gap: var(--s2);
  width: 100%;
  min-height: var(--row);
  padding: 0 var(--s2) 0 calc(var(--nav-gutter) + var(--s3));
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--dim);
  font: var(--t-small) var(--ui);
  letter-spacing: var(--ls-body);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.side-step:hover {
  background: var(--panel-hi);
  color: var(--ink);
}
.side-step.is-now {
  color: var(--ink);
  font-weight: 500;
}
.side-step.is-later {
  color: var(--dimmer);
}
.side-step-t {
  overflow: hidden;
  text-overflow: ellipsis;
}
```

- [ ] **Step 4: Give the panels a scroll anchor**

`Step.jsx` renders `<section id={id} className="stage …">`, so `.stage` is the
scroll target. Add to the `.stage` rule in `frontend/src/styles.css`:

```css
  scroll-margin-top: calc(var(--topbar-h) + var(--s4));
```

so a step scrolled to lands below the sticky topbar, not behind it. Check which
element actually scrolls — if `.content` or `main` is the scroll container
rather than the document, `scroll-margin-top` still applies to the target, but
confirm the result by scrolling to step 7 and reading the heading.

- [ ] **Step 5: Verify**

Run: `npm test --workspace frontend && npm run build --workspace frontend`
Expected: 69 tests pass, build clean.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/StepNav.jsx frontend/src/App.jsx frontend/src/shell.css frontend/src/styles.css
git commit -m "feat(ui): the order of work in the sidebar"
```

---

### Task 4: The balances panel

**Files:**
- Create: `frontend/src/components/BalancesPanel.jsx`
- Modify: `frontend/src/pages/ConsolePage.jsx` (render it, transfer view only)
- Modify: `frontend/src/styles.css` if a new rule is genuinely needed

**Interfaces:**
- Consumes: `{ dev, wallets, quote, explorer, reload }` — the same shapes
  `WalletsPanel` already takes. Read `frontend/src/components/WalletsPanel.jsx`
  for the balance fields and the `Address` component usage; reuse them.
- Produces: `<BalancesPanel dev={…} wallets={…} quote={…} explorer={…} reload={…} />`.

Read-only. The Transfer view needs to see what every wallet holds without the
generate / import / delete controls of the two wallet panels.

- [ ] **Step 1: Write it**

One pane, one table: a row per wallet (the dev wallet first, labelled), columns
for the address, the native balance and — when the quote is an ERC-20 — the
quote balance, with a totals row. One "Refresh" button calling `reload`. No
other control, no selection, no mutation. Amounts right-aligned with the
existing `.num` class, addresses through the existing `Address` component.

It owns no state beyond a `busy` flag for the refresh.

- [ ] **Step 2: Render it**

In `ConsolePage`, above the fund step, visible only when `view === 'transfer'`.

- [ ] **Step 3: Verify**

Run: `npm test --workspace frontend && npm run build --workspace frontend`

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/BalancesPanel.jsx frontend/src/pages/ConsolePage.jsx frontend/src/styles.css
git commit -m "feat(ui): a read-only balances table for the transfer view"
```

---

### Task 5: The design tokens

**Files:**
- Modify: `frontend/src/styles.css`, the `:root` block only (lines ~310-430)

**Interfaces:**
- Produces: `--ui`, `--data`, `--ls-tight`, `--radius-sm`, `--radius-pill`,
  `--cell-y`. Tasks 6, 7 and 8 use them.

Change the system at its root, before touching a single call site. After this
task the console will look wrong in places — bigger text in cramped boxes,
square-cornered bands poking out of rounded panes. That is expected; Tasks 6-8
fix it. Do not fix call sites here.

- [ ] **Step 1: Typefaces**

Replace the typeface block. Keep the old names as aliases so nothing breaks
mid-migration:

```css
  /* ── TYPEFACES ─────────────────────────────────────────────────────────────
     Two faces, and the split is a rule the operator can read:

       --ui    Inter, for anything a person reads as language — headings,
               labels, buttons, hints, prose, table headers, nav.
       --data  JetBrains Mono, for anything a machine produced and a person
               compares character by character — addresses, hashes, amounts,
               counts, ids, percentages, gas, chain ids, chip values.

     Monospace in a column of figures is not decoration: it is what makes the
     digits line up. Monospace in a sentence is noise, and the console used to
     be written entirely in it. --sans/--mono remain as aliases because ~70
     rules still name them. */
  --ui: 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif;
  --data: 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  --sans: var(--ui);
  --mono: var(--data);
  --display: var(--ui);
```

- [ ] **Step 2: Type scale and tracking**

```css
  --t-micro: 600 11px/16px;
  --t-small: 400 12px/18px;
  --t-base: 400 14px/22px;
  --t-mid: 500 16px/24px;
  --t-fig: 600 22px/28px;
  --t-hero: 600 30px/36px;
  --fs-micro: 11px;
  --fs-small: 12px;
  --fs-base: 14px;
  --fs-mid: 16px;
  --fs-fig: 22px;
  --fs-hero: 30px;

  /* Inter needs less tracking than a monospaced face did, and wants a little
     negative at display sizes. Figures still get none: the cell grid is the one
     claim this design can prove, and tightening a figure would break it. */
  --ls-caps: 0.08em;
  --ls-wide: 0.02em;
  --ls-body: 0;
  --ls-tight: -0.01em;
```

- [ ] **Step 3: Space**

```css
  --pad: 20px;
  --band: 44px;
  --row: 32px;
  --control-h: 38px;
  --control-h-dense: 30px;
  --cell-y: 10px;
  --seq-gap: 20px;
  --lh: 22px;
```

`--lh` is in the type block; move or set it there. `--rail-bottom` already
computes from `--seq-gap` — leave that expression alone.

- [ ] **Step 4: Shape**

```css
  /* Corners, at the radius of the approved mockup. The stylesheet used to argue
     that a terminal does not round its corners; the operator chose otherwise,
     and a 7-step page of hard rectangles reads as a wall. */
  --radius: 10px;
  --radius-sm: 8px;
  --radius-pill: 999px;
  --radius-lg: 12px;
  --radius-dot: 50%;
```

- [ ] **Step 5: Verify it still builds**

Run: `npm test --workspace frontend && npm run build --workspace frontend`
Expected: pass. Visual breakage is expected and is not a failure here.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/styles.css
git commit -m "style(ui): the type, space and shape tokens"
```

---

### Task 6: Classify every font call site in styles.css

**Files:**
- Modify: `frontend/src/styles.css` (~58 `font:` / `font-family:` sites)

**Interfaces:**
- Consumes: `--ui` / `--data` from Task 5.

Mechanical but judged: every site that names `var(--mono)`, `var(--sans)` or
`var(--display)` is re-pointed at `--ui` or `--data` by the rule in Task 5.

- [ ] **Step 1: List them**

```bash
grep -nE "var\(--mono\)|var\(--sans\)|var\(--display\)" frontend/src/styles.css
```

- [ ] **Step 2: Classify each**

**`--data` (machine values) — keep or switch to monospace:**
- addresses and hashes: `.addr`, anything in `Address.jsx`'s classes
- figures and counts: `.num`, `.fig`, `.stat b`, `.cost b`, `.share`, meters,
  the amplitude ladder's numbers, the arm bar's total, the live cycle counter
- the step node's number, the `.chip .v` value side, the statusbar's `b` values
- `input`/`select` whose content is an amount, an address or a hex string
- anything rendering a tx id, job id, gas figure, percentage or chain id

**`--ui` (language) — switch to Inter:** everything else. Specifically
`body`, buttons, labels, `th`, hints, notices, step titles, modal titles,
tags, the brand word, nav rows, placeholder text, `.guide`, prose paragraphs,
and `input`/`select` whose content is a name, symbol, description or URL.

When a rule covers both (a `td` that holds either), prefer `--ui` on the
element and add `--data` to the `.num` / `.addr` class that marks the data
cells — that split already exists in the markup.

- [ ] **Step 3: Apply `--ls-tight`**

Every rule using `--t-mid`, `--t-fig` or `--t-hero` **with `--ui`** gets
`letter-spacing: var(--ls-tight);`. Rules on `--data` keep their existing
tracking. Do not add it to `--t-base` or smaller.

- [ ] **Step 4: Verify**

Run: `npm test --workspace frontend && npm run build --workspace frontend`

Then confirm no site was missed:

```bash
grep -cE "var\(--mono\)|var\(--sans\)|var\(--display\)" frontend/src/styles.css
```

Expected: `0` outside comments. The alias definitions in `:root` stay.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/styles.css
git commit -m "style(ui): words in Inter, machine values in JetBrains Mono"
```

---

### Task 7: The same sweep across shell.css, and the shape fallout

**Files:**
- Modify: `frontend/src/shell.css` (~12 font sites, plus shape)
- Modify: `frontend/src/styles.css` (shape fallout only)

**Interfaces:**
- Consumes: Tasks 5 and 6.

- [ ] **Step 1: Classify shell.css**

Same rule as Task 6. In the shell: the brand word, nav rows, the topbar title
and subtitle, the mode chip's word, notices and the statusbar's labels are
`--ui`. The chip **values** (`.chip .v`, the statusbar `b`), the chain id and the
short factory address are `--data`.

- [ ] **Step 2: Fix the rounded-corner fallout**

A pane's title band is bled to the pane's edges with negative margins. With a
radius on the pane, the band's square corners now poke through. Every container
that has a radius and a bled child needs `overflow: hidden`:

- the pane / card (`.stage`, `.pane`, whatever the step wrapper is called)
- the table card, whose sticky header sits flush with the edge
- the modal
- notices with a coloured left rule

Find them by searching for negative margins next to a radius:

```bash
grep -nE "margin(-(top|left|right))?:\s*(calc\()?-" frontend/src/styles.css
```

- [ ] **Step 3: Round the small things**

Inputs, selects, buttons and tags take `--radius-sm`. The step node and status
dots take `--radius-pill`. The brand glyph takes `--radius-sm`.

- [ ] **Step 4: Let the controls breathe**

`--control-h` moved 34 → 38 px and `--pad` 16 → 20 px, so check the rules that
hardcode a height or an inset near a control and move them onto the tokens.
Table cells take `padding: var(--cell-y) …`.

- [ ] **Step 5: Verify**

Run: `npm test --workspace frontend && npm run build --workspace frontend`

```bash
grep -cE "var\(--mono\)|var\(--sans\)|var\(--display\)" frontend/src/shell.css
```

Expected: `0`.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/shell.css frontend/src/styles.css
git commit -m "style(ui): the shell in Inter, and corners that clip their bands"
```

---

### Task 8: Look at it, in both themes, and fix what is wrong

**Files:**
- Modify: whatever the pass finds, in `frontend/src/`

This task is verification first and repair second. It is **not** optional
polish: Tasks 5-7 changed every measurement in the console and nothing has yet
confirmed the result is legible.

The dry-run server is already running on `http://127.0.0.1:3101` with the Vite
dev server on `http://localhost:5173`. If it is not, start it with
`PORT=3101 API_TARGET=http://127.0.0.1:3101 npm run dev` from the repo root.

- [ ] **Step 1: Walk the Launch tab**

With a browser driver, at 1280 px and at 1440 px, in dark and then light
(`html[data-theme]`), confirm:

- all seven steps present, in order, each numbered, each with its title
- the sidebar lists the seven steps with the right states, and clicking each one
  scrolls its panel under the topbar rather than behind it
- no text is monospace that is a sentence; no address or amount column is not
- no horizontal scrollbar; no control shorter than its neighbour; no title band
  with a square corner on a rounded pane
- the light theme's contrast still holds at weight 400/500

- [ ] **Step 2: Walk the Transfer tab**

- balances, fund, sweep — and nothing else
- no step numbers
- the quote picker is present and works

- [ ] **Step 3: Prove the shared instance**

Start a dry-run funding job on Transfer. Switch to Launch. Step 3 must show the
same job, the same id, still polling. Switch back; it is still there. This is
the one behaviour the whole architecture exists for.

- [ ] **Step 4: Fix what the walk found**

One commit per coherent fix, not one giant commit.

- [ ] **Step 5: Screenshot the result**

Save `launch-dark.png`, `launch-light.png`, `transfer-dark.png` to
`.playwright-mcp/` and look at each one. A blank or broken frame is a failure,
not a pass.

- [ ] **Step 6: Commit**

```bash
git add -A frontend/src
git commit -m "style(ui): the fallout of the new scale, found by looking at it"
```

---

### Task 9: Remove what the rework left dead

**Files:**
- Delete: `frontend/src/components/Sequence.jsx` if unreferenced
- Modify: `frontend/src/styles.css` (its rules, if unreferenced)

- [ ] **Step 1: Prove it is dead**

```bash
grep -rn "Sequence" frontend/src --include=*.jsx --include=*.js
grep -rn "className=\"plan\|className={.*plan\|station" frontend/src --include=*.jsx
```

`Sequence.jsx` is believed unimported. Its CSS lives under
`/* ── the plan, before any of it ── */` (~line 1729 of `styles.css`) and uses
`.plan`, `.station`, `.station-text`, `.station-here`, `.plan-notice`.

**Only delete what nothing references.** If `Step.jsx` or any panel uses one of
those class names, keep that rule and say so in your report.

- [ ] **Step 2: Delete and verify**

Run: `npm test --workspace frontend && npm run build --workspace frontend`

- [ ] **Step 3: Commit**

```bash
git add -A frontend/src
git commit -m "chore(ui): drop the step list the sidebar replaced"
```

---

## Final check

- [ ] `npm test` at the repo root — 594 backend, 69+ frontend, 0 failures
- [ ] `npm run build --workspace frontend` clean
- [ ] Both tabs walked in both themes, screenshots looked at
- [ ] No Relay, no indirect funding, anywhere in the diff
- [ ] `git status` clean
