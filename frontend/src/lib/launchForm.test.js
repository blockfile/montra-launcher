import test from 'node:test';
import assert from 'node:assert/strict';
import { rowOptions, formErrors, preflightBody, windowLabel, splitEvenly, slippageToBps, routeSummary, outcome, isCurrentRequest } from './launchForm.js';

const HYPE = '0x0000000000000000000000000000000000000000';
const MENU = { rows: [
  { id: 0, quote: HYPE, tierPct: 1, window: null, enabled: true },
  { id: 1, quote: HYPE, tierPct: 2, window: null, enabled: true },
  { id: 2, quote: HYPE, tierPct: 1, window: { seconds: 5 }, enabled: true },
  { id: 3, quote: '0x00000000000000000000000000000000000000aa', tierPct: 5, window: null, enabled: true },
] };

test('rowOptions narrows to the quote', () => {
  assert.deepEqual(rowOptions(MENU, HYPE), { tiers: [1, 2], windows: [0, 5] });
});

test('rowOptions ignores disabled rows and an empty menu', () => {
  const m = { rows: [{ quote: HYPE, tierPct: 3, window: null, enabled: false }] };
  assert.deepEqual(rowOptions(m, HYPE), { tiers: [], windows: [] });
  assert.deepEqual(rowOptions(null, HYPE), { tiers: [], windows: [] });
});

test('formErrors runs the shared validators', () => {
  assert.match(formErrors({ name: '', symbol: 'X', description: '', socials: {}, supplyTokens: '', feeRoute: { kind: 'dev' } }).join(), /name/i);
  assert.match(formErrors({ name: 'A', symbol: 'X', description: '', socials: {}, supplyTokens: '', feeRoute: { kind: 'address', address: '0x000000000000000000000000000000000000dEaD' } }).join(), /dead/i);
});

test('formErrors reports a half-built split instead of throwing', () => {
  const errs = formErrors({ name: 'A', symbol: 'X', description: '', socials: {}, supplyTokens: '', feeRoute: { kind: 'split', slots: [{ address: '', share: '5000' }, { address: 'HOLDERS', share: '4000' }] } });
  assert.ok(errs.length >= 2);
});

test('preflightBody carries every field Task 17 reads', () => {
  const body = preflightBody({ name: 'A', symbol: 'A', description: '', socials: {}, logoURI: 'ipfs://x', supplyTokens: '', quote: HYPE, tierPct: 1, windowSec: 0, feeRoute: { kind: 'dev' }, firstBuy: '1', buys: { w1: '0.1', w2: '' }, slippageBps: 100, approveAfterBuy: true }, [{ id: 'w1' }, { id: 'w2' }]);
  assert.deepEqual(body.buys, [{ walletId: 'w1', amount: '0.1' }]);
  for (const k of ['name', 'symbol', 'logoURI', 'quote', 'tierPct', 'windowSec', 'feeRoute', 'firstBuy', 'slippageBps', 'approveAfterBuy']) assert.ok(k in body, k);
});

test('preflightBody drops zero and junk amounts', () => {
  const body = preflightBody({ buys: { a: '0', b: 'x', c: ' 2 ' } }, [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.deepEqual(body.buys, [{ walletId: 'c', amount: '2' }]);
});

test('windowLabel reads None, seconds and minutes', () => {
  assert.equal(windowLabel(0), 'None');
  assert.equal(windowLabel(5), '5 s');
  assert.equal(windowLabel(300), '5 min');
  assert.equal(windowLabel(90), '90 s');
});

test('splitEvenly shares a total across wallets without losing a unit', () => {
  const out = splitEvenly('1', ['a', 'b', 'c'], 18);
  assert.deepEqual(Object.keys(out), ['a', 'b', 'c']);
  assert.equal(out.a, '0.333333333333333333');
  assert.deepEqual(splitEvenly('', ['a'], 18), {});
  assert.deepEqual(splitEvenly('1', [], 18), {});
});

test('slippageToBps turns a percent string into whole basis points', () => {
  assert.equal(slippageToBps('1'), 100);
  assert.equal(slippageToBps('0.5'), 50);
  assert.equal(slippageToBps(''), null);
  assert.equal(slippageToBps('abc'), null);
});

test('routeSummary names the recipients the plan will actually use', () => {
  const dead = '0x00000000000000000000000000000000000000aa';
  assert.equal(routeSummary({ params: { feeRecipients: [], feeShares: [] } }), 'Dev wallet');
  assert.equal(routeSummary({ params: { feeRecipients: [dead], feeShares: [10000] } }), `${dead} (100%)`);
  assert.equal(
    routeSummary({ params: { feeRecipients: ['0x0000000000000000000000000000000000000001', dead], feeShares: [7500, 2500] } }),
    `Holders (75%), ${dead} (25%)`
  );
});

test('outcome words a buy or sell status and warns on unconfirmed', () => {
  assert.deepEqual(outcome('mined'), { label: 'mined', tone: 'ok' });
  assert.equal(outcome('failed').tone, 'bad');
  const u = outcome('unconfirmed');
  assert.match(u.label, /may still land; press Resume/);
  assert.equal(u.tone, 'wait');
  assert.deepEqual(outcome(undefined), { label: '—', tone: 'none' });
  assert.deepEqual(outcome(undefined, { running: true }), { label: 'pending', tone: 'wait' });
  assert.equal(outcome('signed', { dryRun: true }).label, 'signed (dry run)');
});

test('isCurrentRequest rejects a response whose counter has moved on', () => {
  assert.equal(isCurrentRequest(3, 3), true);
  assert.equal(isCurrentRequest(3, 4), false);
});

test('an expired buy or sell (past its deadline, no receipt) says Resume re-quotes it', () => {
  const e = outcome('expired');
  assert.equal(e.tone, 'bad');
  assert.match(e.label, /expired/);
  assert.match(e.label, /Resume/);
});
