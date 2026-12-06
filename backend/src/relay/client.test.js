'use strict';
// The Relay client's checks for a sweep: a wallet pays its whole spendable balance to a Relay
// deposit address (EXACT_INPUT) and the source receives that less Relay's fee. These tests pin what
// is checked before a wallet signs: who pays, where to, exactly how much, who is paid, and the fee.
const test = require('node:test');
const assert = require('node:assert/strict');
const { getAddress } = require('ethers');
const { requestQuote, sweepDepositOf } = require('./client');
const { fakeFetch } = require('../../test/helpers/fakeFetch');

const ZERO = '0x0000000000000000000000000000000000000000';
const WALLET = getAddress('0x1111111111111111111111111111111111111111');
const SOURCE = getAddress('0x2222222222222222222222222222222222222222');
const DEP = getAddress('0x0042f0d087c59427c74321f2cfdce1690696509d');
const OTHER = getAddress('0x3333333333333333333333333333333333333333');
const RID = `0x${'a1'.repeat(32)}`;
const E = (n) => BigInt(Math.round(Number(n) * 1e6)) * 10n ** 12n;
const FEE = 464718758619680n;
const AMOUNT = E('0.5');
const LIMITS = { maxFeeBps: 100, maxFeeWei: E('0.002') };
const ASK = { wallet: WALLET, recipient: SOURCE, amountWei: AMOUNT, chainId: 99901, ...LIMITS };

// A POST /quote/v2 answer for an EXACT_INPUT send with useDepositAddress.
function quote({ from = WALLET, to = DEP, value = AMOUNT, data = '0x', chainId = 99901, out = AMOUNT - FEE, recipient = SOURCE, requestId = RID, depositAddress = DEP, gas = '90000' } = {}) {
  return {
    requestId,
    steps: [{ id: 'deposit', kind: 'transaction', requestId, depositAddress, items: [{ status: 'incomplete', data: { from, to, data, value: value.toString(), chainId, gas } }] }],
    details: { operation: 'send', sender: from, recipient, currencyIn: { amount: value.toString() }, currencyOut: { amount: out.toString() } },
  };
}
// The same in the /quote/v3 shape.
function v3(opts) {
  const q = quote(opts);
  const [s] = q.steps;
  return { requestId: q.requestId, steps: [{ id: 'deposit', kind: 'transaction', data: s.items[0].data, depositAddress: { address: s.depositAddress } }], details: q.details };
}

test('a good sweep quote gives a plain transfer of exactly the amount, at a plain transfer\'s gas, in both quote shapes', () => {
  for (const q of [quote(), v3()]) {
    const d = sweepDepositOf(q, ASK);
    assert.deepEqual(d, { tx: { to: DEP, data: '0x', value: AMOUNT, gasLimit: 21000n }, requestId: RID, depositAddress: DEP, outWei: AMOUNT - FEE });
  }
});

test('anything that differs from what was asked is refused before signing', () => {
  const refuses = (opts, pattern) => assert.throws(() => sweepDepositOf(quote(opts), ASK), pattern);
  refuses({ chainId: 1 }, /chain 1, not 99901/);
  refuses({ from: OTHER }, /another sender/);
  refuses({ to: OTHER }, /not to its deposit address/);
  refuses({ data: '0xdeadbeef' }, /calldata/);
  refuses({ recipient: OTHER }, /quoted for recipient/);
  refuses({ value: AMOUNT + 1n }, /not the 500000000000000000 the wallet has to send/);
  refuses({ value: AMOUNT - 1n }, /not the 500000000000000000 the wallet has to send/);
  refuses({ out: 0n }, /nothing to arrive/);
  refuses({ out: AMOUNT + 1n }, /to arrive for a deposit/);
  assert.throws(() => sweepDepositOf({ steps: [], details: {} }, ASK), /deposit step/);
  assert.throws(() => sweepDepositOf({ steps: [{ id: 'deposit', depositAddress: DEP, items: [{ data: { from: WALLET } }] }], details: {} }, ASK), /request id/);
  assert.throws(() => sweepDepositOf({ requestId: RID, steps: [{ id: 'deposit', items: [{ data: { from: WALLET } }] }], details: {} }, ASK), /deposit address/);
});

test('a fee above the limit makes the wallet dust: reported, never thrown and never signed', () => {
  // The limit is the larger of 1% of the amount and 0.002 HYPE. For 0.5 HYPE that is 0.005.
  assert.equal(sweepDepositOf(quote({ out: AMOUNT - E('0.005') }), ASK).outWei, AMOUNT - E('0.005'));
  assert.deepEqual(sweepDepositOf(quote({ out: AMOUNT - E('0.005') - 1n }), ASK), { dust: true, feeWei: E('0.005') + 1n, allowedWei: E('0.005') });
  // For a small amount the flat 0.002 is the limit.
  const small = { ...ASK, amountWei: E('0.01') };
  assert.equal(sweepDepositOf(quote({ value: E('0.01'), out: E('0.008') }), small).outWei, E('0.008'));
  assert.equal(sweepDepositOf(quote({ value: E('0.01'), out: E('0.008') - 1n }), small).dust, true);
});

test('a sweep quote is asked as EXACT_INPUT from the wallet, to the source, refunds to the wallet', async () => {
  const fetchImpl = fakeFetch([() => ({ json: quote() })]);
  const ctx = { config: { chainId: 99901, relayApiUrl: 'https://relay.test' }, fetchImpl };
  await requestQuote(ctx, { from: WALLET, recipient: SOURCE, amountWei: AMOUNT, tradeType: 'EXACT_INPUT', refundTo: WALLET });
  assert.equal(fetchImpl.seen[0].url, 'https://relay.test/quote/v2');
  assert.deepEqual(JSON.parse(fetchImpl.seen[0].init.body), {
    user: WALLET, recipient: SOURCE, originChainId: 99901, destinationChainId: 99901, originCurrency: ZERO, destinationCurrency: ZERO,
    amount: AMOUNT.toString(), tradeType: 'EXACT_INPUT', useDepositAddress: true, strict: true, refundTo: WALLET,
  });
});
