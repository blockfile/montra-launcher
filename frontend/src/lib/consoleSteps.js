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
