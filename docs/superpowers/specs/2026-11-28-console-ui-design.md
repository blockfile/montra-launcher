# Console UI rework — one flow, a transfer-only tab, and a readable type system

**Date:** 2026-11-28
**Status:** approved (structure and typeface chosen by the operator)

## Why

Three complaints, one rework:

1. **The procedure is cut in half.** Steps 1–4 (dev wallet, bundle wallets, fund,
   sweep) live on the Transfer tab and steps 5–7 (launch, result, sell) on the
   Launch tab. A launch therefore means switching tabs mid-run, and the sweep —
   the last thing you do — sits on the first tab.
2. **There is no money-only view.** Moving funds between wallets, with no launch
   in sight, means walking past the launch form.
3. **It reads like a terminal dump.** 13 px monospace for prose, 16 px pane
   insets, zero corner radius, 0.12 em tracking on labels. Dense, and tiring to
   read for the length of a launch.

Out of scope, deliberately: **Relay / "break the edge" funding is not being
ported.** Both ends are on the same chain, so it bridges nothing; its only
product is that no on-chain transaction connects the funder to the bundle
wallets, which exists to defeat the bundle checks buyers run. Funding stays
direct and visible, as decided at the start of this port. See
`[[montra-launcher-port]]` and `docs/research/pons-launcher-port-map.md`.

## 1. Structure

### 1.1 One mounted page, two views

Today `TransferPage` and `LaunchPage` are two components, each loading wallets,
each owning a `token`, each rendering its own panels. Fund and sweep must now
appear on **both** tabs and share one running job.

The answer is not to lift state out of the panels. It is to stop having two
pages: **one `ConsolePage` holds every panel, mounted exactly once**, and the
tab decides which are visible.

```
ConsolePage                       launch   transfer
  quote row                         ·         ·
  BalancesPanel   (new, read-only)            ·
  DevWalletPanel      step 1         ·
  WalletsPanel        step 2         ·
  FundPanel           step 3         ·         ·
  LaunchForm          step 4         ·
  LaunchResult        step 5         ·
  SellPanel           step 6         ·
  SweepPanel          step 7         ·         ·
  RecentJobsPanel                    ·         ·
  HistoryPanel                       ·
  ActivityPanel                      ·
```

Each panel is wrapped in `<div hidden={!visible}>`. Consequences, all free:

- A funding run started on Transfer **is** the run shown on Launch step 3 — the
  same component instance, not two views of synchronised state.
- One `/api/wallets` load, not two. (Both pages poll it today; that is a bug
  this removes.)
- One poll per job, because there is one `usePollJob` per job.
- Form state survives a tab switch, as it does today.
- No change to the internals of `FundPanel` (420 lines) or `SweepPanel` (268).

Panel order in the DOM is the Launch order, and the Transfer subset
(fund → sweep) is already in that order, so one DOM order serves both views.

### 1.2 The steps

Launch tab, in order: **1** Dev wallet · **2** Bundle wallets · **3** Fund the
wallets · **4** Launch · **5** Result · **6** Sell · **7** Sweep back.

The quote picker is rendered **once, at the top of the page**, above the first
visible panel of whichever view is open: above step 1 on Launch, above the
balances on Transfer. One instance serves both views, which §1.1's table already
shows. (An earlier draft said "into step 1"; that contradicted the table, and
putting it inside step 1's wrapper would hide it on Transfer and need a second
instance there.) `LaunchForm` keeps its own quote field at step 4; both are
bound to the one app-level `quote`, so they cannot disagree.

Transfer tab: balances, then **Fund the wallets**, then **Sweep back** — no step
numbers, because two operations in no fixed order are not a procedure. The same
panels render without their number when `view === 'transfer'`.

### 1.3 `BalancesPanel` (new)

Read-only, Transfer only: one table of the dev wallet and every bundle wallet
with native and quote balances, totals, and a refresh. It reads the data the
page already holds and owns no state. It exists so the Transfer tab can show
balances without the generate / import / delete controls of `DevWalletPanel`
and `WalletsPanel`.

### 1.4 Sidebar

```
montra·launcher
  PAGES
  ▸ Launch            ← active
      ① Dev wallet          (done: jade fill)
      ② Bundle wallets      (done: jade fill)
      ③ Fund                ← current
      ④ Launch
      ⑤ Result
      ⑥ Sell
      ⑦ Sweep back
  ▸ Transfer
```

- The seven step rows render **only while Launch is the active tab**.
- Each row shows the step's own state with the existing `Node` component, as
  `Node` draws it: done is the number on a jade fill, now is a full-ink number
  on a raised fill, later is a grey number on the recessed fill.
- Clicking a row scrolls its panel into view, `behavior: 'smooth'` unless the
  operating system asks for reduced motion, in which case `'auto'`, then moves
  focus to the step's `<section>` with `{ preventScroll: true }`. The section
  has `tabIndex={-1}`, so it takes focus without entering the tab order.
- The current step carries `aria-current="step"`; the nav is a `<nav>` with an
  accessible name, and the rows are an `<ol>` of `<li>`s, each holding its
  button, so assistive tech hears "n of 7". A done row carries visually hidden
  text "done" (ARIA has no word for it); the current row relies on
  `aria-current="step"`, which screen readers already announce.
- Each step panel gets `scroll-margin-top` so a scrolled-to heading is not hidden
  under the sticky topbar.
- Two notions, both derived and never stored, both in the one pure module
  `lib/consoleSteps.js`:
  - **Each step's own state** (`stepState`): `done` when what the step produces
    exists (a dev wallet, bundle wallets, a launch of the token in play); `now`
    when the step is ready and not done; `later` otherwise. Funding, the result,
    selling and the sweep are never `done`, because each can be run again.
    Several steps can be `now` at once. The panel nodes and the sidebar nodes
    draw this state.
  - **The current step** (`currentStep`), exactly one: no dev wallet → Dev
    wallet; no bundle wallets → Bundle wallets; not launched → Launch if every
    bundle wallet is funded, else Fund; otherwise → Sell. Result is a readout
    and Sweep back the wind-down, so neither is ever current. Only the current
    row carries `aria-current="step"` and the row emphasis (ink, weight 500); a
    `now` row that is not current is marked by its node alone.
  - "Launched" means the token in the box has a launch record (matched by
    address, case-insensitive), not that any launch was ever recorded. "Funded"
    means bundle wallets exist and every one's HYPE balance was read and is
    positive.

### 1.5 New and changed files

| File | What |
| --- | --- |
| `src/pages/ConsolePage.jsx` | new — the single page; absorbs both current pages |
| `src/pages/TransferPage.jsx`, `src/pages/LaunchPage.jsx` | deleted |
| `src/components/BalancesPanel.jsx` | new — read-only balances |
| `src/components/StepNav.jsx` | new — the sidebar step list |
| `src/lib/consoleSteps.js` | new — pure: the step model, states, visibility |
| `src/lib/consoleSteps.test.js` | new — tests for the above |
| `src/App.jsx` | sidebar gains `StepNav`; renders `ConsolePage` once |
| `src/styles.css`, `src/shell.css` | the type and space system below |
| `src/components/Sequence.jsx` | deleted if provably unreferenced, with its CSS |

`src/lib/consoleSteps.js` exports:

- `STEPS` — `[{ key, n, id, title, detail, views }]`, the order of work.
- `stepState(key, facts) → 'done' | 'now' | 'later'` where `facts` is
  `{ hasDev, walletCount, launched, hasToken }`.
- `visibleSteps(view) → STEPS[]` filtered by `views.includes(view)`.
- `stepModel(view, facts) → [{ ...step, state }]` for the nav and the panels.

Pure, no React, no DOM — so it is the one piece under unit test.

## 2. The visual system

Typefaces chosen by the operator: **Inter for words, JetBrains Mono for machine
values**. Both are already vendored by `@fontsource` and self-hosted; no new
dependency, no network font.

### 2.1 The rule

Today the stylesheet says monospace is the body voice "because nearly everything
here is machine-produced". That is backwards for prose: it is why the console
reads as a dump. The rule inverts:

> **Inter** for anything a person reads as language — headings, labels, buttons,
> hints, prose, table headers, nav.
> **JetBrains Mono** for anything a machine produced and a person compares
> character by character — addresses, hashes, amounts, counts, ids, percentages,
> gas, chain ids, and the value side of a status chip.

Monospace in a column of figures is not decoration: it is what makes the digits
line up. Monospace in a sentence is noise.

Two new semantic tokens, with the old names kept as aliases so no rule breaks
mid-migration:

```css
--ui:   'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif;
--data: 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
--sans: var(--ui);    /* legacy alias */
--mono: var(--data);  /* legacy alias */
--display: var(--ui); /* was var(--mono) */
```

Every one of the ~70 `font:` sites in `styles.css` and `shell.css` is then
classified `--ui` or `--data` against the rule. Inputs follow their content: an
amount or address field keeps `--data`; a name, symbol, description or URL field
takes `--ui`.

### 2.2 Type scale

| Token | Was | Now | Used for |
| --- | --- | --- | --- |
| `--t-micro` | `700 10px/16px` | `600 11px/16px` | uppercase eyebrows, chips, `th` |
| `--t-small` | `400 11px/16px` | `400 12px/18px` | hints, step detail |
| `--t-base` | `400 13px/20px` | `400 14px/22px` | body, buttons, inputs, `td` |
| `--t-mid` | `500 15px/20px` | `500 16px/24px` | pane headings, modal titles |
| `--t-fig` | `700 20px/24px` | `600 22px/28px` | the one figure a pane acts on |
| `--t-hero` | `700 28px/32px` | `600 30px/36px` | the arm bar total |
| `--lh` | `20px` | `22px` | the baseline every step lands on |

Weights drop from 700 to 600 at display sizes: Inter at 700 is heavier than
JetBrains Mono at 700, and 600 holds the same hierarchy without shouting. The
`--fs-*` bare sizes move with their `--t-*` partner.

Tracking, loosened for mono and tightened for Inter:

| Token | Was | Now |
| --- | --- | --- |
| `--ls-caps` | `0.12em` | `0.08em` |
| `--ls-wide` | `0.04em` | `0.02em` |
| `--ls-body` | `0.01em` | `0` |
| `--ls-tight` | — | `-0.01em` (new: `--t-mid` and larger) |

### 2.3 Space

| Token | Was | Now | What it measures |
| --- | --- | --- | --- |
| `--pad` | `16px` | `20px` | a pane's inset |
| `--band` | `30px` | `44px` | the title band |
| `--row` | `28px` | `32px` | a nav row |
| `--seq-gap` | `24px` | `20px` | between panes |
| `--control-h` | `34px` | `38px` | every input, select and button |
| `--control-h-dense` | `26px` | `30px` | the same inside a table cell |
| `--cell-y` | — | `10px` (new) | a table cell's vertical padding |

`--rail-bottom` stays computed from `--seq-gap`, so the spine still lands on the
next pane's edge.

### 2.4 Shape

Corners come back, at the radius of the approved mockup:

| Token | Was | Now |
| --- | --- | --- |
| `--radius` | `0` | `10px` (panes, cards, notices) |
| `--radius-sm` | — | `8px` (new: inputs, buttons, tags) |
| `--radius-pill` | — | `999px` (new: step dots, status chips) |
| `--radius-lg` | `0` | `12px` (modals) |

A pane's title band is bled to its edges with negative margins, so a rounded
pane needs `overflow: hidden` or the band's square corners will poke through.
The same applies to a table whose header is flush with a card's edge.

Colour, theming and motion are **unchanged**. Both themes must still pass, and
the light theme is checked explicitly — it is the one most likely to break on a
font-weight change.

## 3. Error handling

Nothing new. The rework moves and restyles existing panels; every refusal,
conflict dialog, dry-run guard and job state behaves as it does today. The two
places where behaviour touches this work:

- **A step's state is a presentation of facts, never a gate.** A `later` step is
  drawn grey and says what it waits on, and its controls stay live — an operator
  who knows better than the sequence must not be locked out of their own wallets
  by a presentation layer. This is the existing rule in `Step.jsx` and it holds.
- **A hidden panel keeps running.** Switching to Transfer while a launch job
  polls must not stop that poll; `hidden` does not unmount.

## 4. Testing

- **Unit (`node --test`):** `consoleSteps.js` — every step's state across the
  fact combinations, the visibility filter per view, the order, and that
  `visibleSteps('transfer')` is exactly fund and sweep.
- **Regression:** all 56 existing frontend tests and 594 backend tests pass
  unchanged. No backend change is in scope.
- **Build:** `npm run build` clean.
- **In the browser, against the dry-run server**, both themes:
  - Launch tab: all seven steps present, in order, numbered, sidebar states
    correct, each nav row scrolls to its panel.
  - Transfer tab: balances, fund, sweep only; no step numbers.
  - Start a dry-run funding job on Transfer, switch to Launch, and confirm step 3
    shows the same job with the same id, still polling.
  - No monospace left in prose; no sans-serif left in an address or amount
    column.
  - No horizontal overflow at 1280 px and at 1440 px.

## 5. Not in this spec

- Relay / indirect funding of any kind (refused; see Why).
- Any backend change.
- Colour or theme changes.
- The menu's 30-second first load (a caching question, tracked separately).
