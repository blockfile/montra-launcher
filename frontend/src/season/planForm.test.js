import { test } from 'node:test';
import assert from 'node:assert/strict';
import { campaignRange, formFromParams, formProblem, gapField, gapMs, paramsFromForm } from './planForm.js';

const DEFAULTS = { days: 3, perDayMin: 10, perDayMax: 30, amountMin: '0.05', amountMax: '0.15', gapMinMs: 20 * 60_000, gapMaxMs: 4 * 3_600_000 };
const LIMITS = { days: [1, 90], perDay: [1, 200], gapMs: [60_000, 24 * 3_600_000] };

test('the server defaults fill the form: minutes stay minutes, whole hours read as hours', () => {
  assert.deepEqual(formFromParams(DEFAULTS), {
    days: '3',
    perDayMin: '10',
    perDayMax: '30',
    amountMin: '0.05',
    amountMax: '0.15',
    gapMin: '20',
    gapMinUnit: 'min',
    gapMax: '4',
    gapMaxUnit: 'h',
  });
});

test('the form converts back to exactly the params it came from', () => {
  assert.deepEqual(paramsFromForm(formFromParams(DEFAULTS)), DEFAULTS);
  const odd = { ...DEFAULTS, gapMinMs: 90 * 60_000, gapMaxMs: 24 * 3_600_000 };
  assert.deepEqual(paramsFromForm(formFromParams(odd)), odd);
});

test('gap fields: 90 minutes is minutes, 2 hours is hours, nothing is blank', () => {
  assert.deepEqual(gapField(90 * 60_000), { value: '90', unit: 'min' });
  assert.deepEqual(gapField(2 * 3_600_000), { value: '2', unit: 'h' });
  assert.deepEqual(gapField(undefined), { value: '', unit: 'min' });
  assert.equal(gapMs('1.5', 'h'), 5_400_000);
  assert.equal(gapMs('20', 'min'), 1_200_000);
  assert.ok(Number.isNaN(gapMs('', 'min')));
  assert.ok(Number.isNaN(gapMs('abc', 'h')));
});

test('amounts stay decimal strings, trimmed, never numbers', () => {
  const p = paramsFromForm({ ...formFromParams(DEFAULTS), amountMin: ' 0.050000 ', amountMax: '0.15' });
  assert.equal(p.amountMin, '0.050000');
  assert.equal(typeof p.amountMax, 'string');
});

test('a sound form has no problem; each broken field is named', () => {
  const ok = formFromParams(DEFAULTS);
  assert.equal(formProblem(ok, LIMITS), '');
  assert.match(formProblem({ ...ok, days: '' }, LIMITS), /days/);
  assert.match(formProblem({ ...ok, days: '91' }, LIMITS), /between 1 and 90/);
  assert.match(formProblem({ ...ok, perDayMin: '40' }, LIMITS), /per-day minimum/);
  assert.match(formProblem({ ...ok, perDayMax: '201' }, LIMITS), /at most 200/);
  assert.match(formProblem({ ...ok, amountMin: 'x' }, LIMITS), /HYPE/);
  assert.match(formProblem({ ...ok, amountMin: '0.2' }, LIMITS), /amount minimum/);
  assert.match(formProblem({ ...ok, gapMin: '5', gapMinUnit: 'h' }, LIMITS), /gap minimum/);
  assert.match(formProblem({ ...ok, gapMax: '25', gapMaxUnit: 'h' }, LIMITS), /24 hours/);
  assert.match(formProblem({ ...ok, gapMin: '' }, LIMITS), /gaps must be numbers/);
});

test('a campaign holds between days x min and days x max wallets', () => {
  assert.deepEqual(campaignRange(formFromParams(DEFAULTS)), [30, 90]);
});
