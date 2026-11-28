import test from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, VIEWS, TRANSFER_PANELS, stepState, transferState, visibleSteps, stepModel, currentStep } from './consoleSteps.js';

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

test('every step is a launch step; the transfer view has none of them', () => {
  for (const s of STEPS) assert.deepEqual(s.views, ['launch'], s.key);
  assert.deepEqual(visibleSteps('transfer'), []);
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

test('stepModel on the transfer view is empty: the transfer tab has its own panels', () => {
  assert.deepEqual(stepModel('transfer', { ...NONE, hasDev: true, walletCount: 3 }), []);
});

test('TRANSFER_PANELS are source, dest, send, sweep', () => {
  assert.deepEqual(TRANSFER_PANELS, [
    { key: 'source', id: 'transfer-source', title: 'Source wallet' },
    { key: 'dest', id: 'transfer-dest', title: 'Destination wallets' },
    { key: 'send', id: 'transfer-send', title: 'Send — one to many' },
    { key: 'sweep', id: 'transfer-sweep', title: 'Sweep back to source' },
  ]);
});

test('transferState follows the source and the destinations', () => {
  assert.equal(transferState('source', { hasSource: false, destCount: 0 }), 'now');
  assert.equal(transferState('source', { hasSource: true, destCount: 0 }), 'done');
  assert.equal(transferState('dest', { hasSource: false, destCount: 0 }), 'later');
  assert.equal(transferState('dest', { hasSource: true, destCount: 0 }), 'now');
  assert.equal(transferState('dest', { hasSource: true, destCount: 3 }), 'done');
  for (const key of ['send', 'sweep']) {
    assert.equal(transferState(key, { hasSource: true, destCount: 0 }), 'later', key);
    assert.equal(transferState(key, { hasSource: false, destCount: 2 }), 'later', key);
    assert.equal(transferState(key, { hasSource: true, destCount: 2 }), 'now', key);
  }
  assert.equal(transferState('nope', { hasSource: true, destCount: 2 }), 'later');
  assert.equal(transferState('send'), 'later');
});

test('VIEWS names both views', () => {
  assert.deepEqual([...VIEWS].sort(), ['launch', 'transfer']);
});

// ── the one current step ────────────────────────────────────────────────────
// Each step's own state can be `now` for several steps at once; the current
// step is a separate, single answer to "which one am I on".

const READY_TO_FUND = { hasDev: true, walletCount: 3, funded: false, launched: false, hasToken: false };

test('with no dev wallet, the current step is the dev wallet, whatever else is true', () => {
  assert.equal(currentStep({ ...NONE, funded: false }), 'dev');
  assert.equal(currentStep({ hasDev: false, walletCount: 3, funded: true, launched: true, hasToken: true }), 'dev');
});

test('with a dev wallet and no bundle wallets, the current step is the bundle wallets', () => {
  assert.equal(currentStep({ ...NONE, hasDev: true }), 'wallets');
});

test('with wallets that are not all funded and no launch, the current step is funding', () => {
  assert.equal(currentStep(READY_TO_FUND), 'fund');
});

test('with every wallet funded and no launch, the current step is the launch', () => {
  assert.equal(currentStep({ ...READY_TO_FUND, funded: true }), 'launch');
});

test('once the token in play has launched, the current step is selling', () => {
  assert.equal(currentStep({ ...READY_TO_FUND, launched: true, hasToken: true }), 'sell');
  assert.equal(currentStep({ ...READY_TO_FUND, funded: true, launched: true, hasToken: true }), 'sell');
});

test('the result and the sweep are never the current step', () => {
  for (const hasDev of [false, true])
    for (const walletCount of [0, 3])
      for (const funded of [false, true])
        for (const launched of [false, true])
          for (const hasToken of [false, true]) {
            const k = currentStep({ hasDev, walletCount, funded, launched, hasToken });
            assert.notEqual(k, 'result');
            assert.notEqual(k, 'sweep');
          }
});

test('every combination of facts has exactly one current step, and it is a real step', () => {
  const keys = STEPS.map((s) => s.key);
  let seen = 0;
  for (const hasDev of [false, true])
    for (const walletCount of [0, 3])
      for (const funded of [false, true])
        for (const launched of [false, true])
          for (const hasToken of [false, true]) {
            const facts = { hasDev, walletCount, funded, launched, hasToken };
            const k = currentStep(facts);
            assert.equal(typeof k, 'string', JSON.stringify(facts));
            assert.equal(keys.filter((x) => x === k).length, 1, `${JSON.stringify(facts)} -> ${k}`);
            seen += 1;
          }
  assert.equal(seen, 32);
});

test('currentStep normalises its facts the way stepState does', () => {
  assert.equal(currentStep(), 'dev');
  assert.equal(currentStep({}), 'dev');
  assert.equal(currentStep({ hasDev: 1, walletCount: '3' }), 'fund');
  assert.equal(currentStep({ hasDev: 1, walletCount: 'lots' }), 'wallets');
  assert.equal(currentStep({ hasDev: true, walletCount: 3, funded: 'yes' }), 'launch');
});

test('the current step does not change any step\'s own state', () => {
  const f = { hasDev: true, walletCount: 3, funded: true, launched: true, hasToken: true };
  assert.equal(currentStep(f), 'sell');
  // Several steps are still `now` at once; that is each step's own state.
  const now = STEPS.filter((s) => stepState(s.key, f) === 'now').map((s) => s.key);
  assert.deepEqual(now, ['fund', 'result', 'sell', 'sweep']);
});
