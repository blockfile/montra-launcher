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
