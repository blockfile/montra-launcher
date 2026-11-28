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
    views: ['launch'],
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
    views: ['launch'],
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

// Every reader of the facts sees the same shape, whatever the caller passed.
function normalise(facts = {}) {
  return {
    hasDev: Boolean(facts.hasDev),
    walletCount: Number(facts.walletCount) || 0,
    funded: Boolean(facts.funded),
    launched: Boolean(facts.launched),
    hasToken: Boolean(facts.hasToken),
  };
}

/**
 * `done` | `now` | `later` for one step.
 *
 * Presentation only. A `later` step is drawn grey and says what it waits on; it
 * is never disabled, because an operator who knows better than the sequence
 * must not be locked out of their own wallets by a presentation layer.
 */
export function stepState(key, facts = {}) {
  const f = normalise(facts);
  if (!BY_KEY.has(key)) return 'later';
  if (DONE[key](f)) return 'done';
  return READY[key](f) ? 'now' : 'later';
}

/**
 * The one step you are on, as a key. Several steps can be `now` at once (funding
 * and the sweep are never done, and both open as soon as wallets exist); this is
 * the single answer the sidebar marks as current.
 *
 * Result and Sweep are never it: the result is a readout of a launch, not
 * something you do, and the sweep is the wind-down after selling, so once the
 * token in play has launched you are on Sell.
 */
export function currentStep(facts = {}) {
  const f = normalise(facts);
  if (!f.hasDev) return 'dev';
  if (f.walletCount === 0) return 'wallets';
  if (!f.launched) return f.funded ? 'launch' : 'fund';
  return 'sell';
}

/** The steps one view shows, in the order of work. An unknown view shows none. */
export function visibleSteps(view) {
  if (!VIEWS.has(view)) return [];
  return STEPS.filter((s) => s.views.includes(view));
}

// The Transfer tab's own panels. Not launch steps: they run on the transfer scope's
// source and destination wallets, which the launch tab never touches.
export const TRANSFER_PANELS = [
  { key: 'source', id: 'transfer-source', title: 'Source wallet' },
  { key: 'dest', id: 'transfer-dest', title: 'Destination wallets' },
  { key: 'send', id: 'transfer-send', title: 'Send — one to many' },
  { key: 'sweep', id: 'transfer-sweep', title: 'Sweep back to source' },
];

/** `done` | `now` | `later` for one Transfer panel. Presentation only, like stepState. */
export function transferState(key, { hasSource = false, destCount = 0 } = {}) {
  const ready = Boolean(hasSource) && destCount > 0;
  switch (key) {
    case 'source': return hasSource ? 'done' : 'now';
    case 'dest': return destCount > 0 ? 'done' : hasSource ? 'now' : 'later';
    case 'send':
    case 'sweep': return ready ? 'now' : 'later';
    default: return 'later';
  }
}

/** The visible steps with their live state attached, for the nav and the page. */
export function stepModel(view, facts) {
  return visibleSteps(view).map((s) => ({ ...s, state: stepState(s.key, facts) }));
}
