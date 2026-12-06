'use strict';

// Relay (https://relay.link), as the jobs use it: ask for a quote, check the deposit it asks for
// before anything is signed, and read what Relay says became of a request. Nothing here signs or
// sends; the jobs do that through runStep (jobs/relayFund.js, jobs/relaySweep.js).
//
// Relay's public API lists the sender (`user`) and the `recipient` of every request, so a send
// through Relay keeps the link between two wallets off the chain only.

const { getAddress } = require('ethers');
const { GAS } = require('../montra/trade');

const NATIVE = '0x0000000000000000000000000000000000000000';
const MINUTE = 60_000;
const defaultSleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const wei = (value) => BigInt(value || 0);
const same = (a, b) => {
  try { return getAddress(a) === getAddress(b); } catch { return false; }
};

const baseUrl = (config) => String(config.relayApiUrl || 'https://api.relay.link').replace(/\/+$/, '');

function headers(config) {
  const out = { accept: 'application/json', 'content-type': 'application/json' };
  if (config.relayApiKey) out['x-api-key'] = config.relayApiKey;
  return out;
}

// POST /quote/v2 is deprecated and retires on 2027-02-23; /quote/v3 needs an API key. With
// RELAY_API_KEY set, quotes go to v3. depositOf and sweepDepositOf read both response shapes.
// EXACT_OUTPUT: `amountWei` is what must arrive. EXACT_INPUT: it is what the sender pays in.
async function requestQuote(ctx, { from, recipient, amountWei, tradeType = 'EXACT_OUTPUT', refundTo = from }) {
  const version = ctx.config.relayApiKey ? 'v3' : 'v2';
  let res;
  try {
    res = await ctx.fetchImpl(`${baseUrl(ctx.config)}/quote/${version}`, {
      method: 'POST',
      headers: headers(ctx.config),
      body: JSON.stringify({
        user: getAddress(from),
        recipient: getAddress(recipient),
        originChainId: Number(ctx.config.chainId),
        destinationChainId: Number(ctx.config.chainId),
        originCurrency: NATIVE,
        destinationCurrency: NATIVE,
        amount: amountWei.toString(),
        tradeType,
        useDepositAddress: true,
        strict: true,
        refundTo: getAddress(refundTo),
      }),
    });
  } catch (err) {
    // Relay unreachable: nothing was quoted, so asking again is safe.
    throw Object.assign(new Error(`Relay quote failed: ${err.message}`), { retryable: true });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = body.message || body.error || 'no reason given';
    throw Object.assign(new Error(`Relay quote failed (${res.status}): ${why}`), { retryable: res.status === 429 || res.status >= 500, status: res.status });
  }
  return body;
}

// The parts of a quote both deposit checks read. v2: the transaction is the step's item; v3: it is
// on the step itself.
function depositParts(quote) {
  const step = (quote.steps || []).find((s) => s && s.id === 'deposit');
  if (!step) throw new Error('Relay quote did not include a deposit step');
  const item = Array.isArray(step.items) ? step.items.find((i) => i && i.data) : null;
  const data = (item && item.data) || step.data;
  if (!data) throw new Error('Relay quote did not include a deposit transaction');
  const requestId = step.requestId || quote.requestId;
  if (!requestId) throw new Error('Relay quote did not include a request id');
  const depositAddress = typeof step.depositAddress === 'string' ? step.depositAddress : step.depositAddress && step.depositAddress.address;
  if (!depositAddress) throw new Error('Relay quote did not include a deposit address');
  return { data, requestId, depositAddress, details: quote.details || {} };
}

const allowedFee = (amountWei, maxFeeBps, maxFeeWei) => {
  const byBps = (amountWei * BigInt(maxFeeBps)) / 10000n;
  return byBps > maxFeeWei ? byBps : maxFeeWei;
};

// The deposit a quote asks for, checked against what the job means to pay. Throws before anything
// is signed if Relay asks for anything else.
function depositOf(quote, { source, recipient, amountWei, chainId, maxFeeBps, maxFeeWei }) {
  const { data, requestId, depositAddress, details } = depositParts(quote);

  if (Number(data.chainId) !== Number(chainId)) throw new Error(`Relay returned a deposit on chain ${data.chainId}, not ${chainId}`);
  if (!same(data.from, source)) throw new Error(`Relay returned a deposit from another sender (${data.from}) than the source`);
  if (!same(data.to, depositAddress)) throw new Error(`Relay returned a deposit to ${data.to}, not to its deposit address ${depositAddress}`);
  if (data.data && data.data !== '0x') throw new Error('Relay asked for a deposit with calldata; only a plain transfer is sent');
  if (!same(details.recipient, recipient)) throw new Error(`Relay quoted for recipient ${details.recipient}, not ${recipient}`);
  const out = wei(details.currencyOut && details.currencyOut.amount);
  if (out !== amountWei) throw new Error(`Relay quoted an amount of ${out} wei to arrive, not ${amountWei}`);

  const value = wei(data.value);
  if (value <= 0n) throw new Error('Relay quote did not include a positive deposit');
  const allowed = allowedFee(amountWei, maxFeeBps, maxFeeWei);
  if (value - amountWei > allowed) {
    throw new Error(`Relay asked for a deposit of ${value} wei for ${amountWei} to arrive: a fee of ${value - amountWei} wei, above the ${allowed} allowed (RELAY_MAX_FEE_BPS, RELAY_MAX_FEE_HYPE)`);
  }
  const gas = wei(data.gas || data.gasLimit);
  return {
    tx: { to: getAddress(depositAddress), data: '0x', value, gasLimit: gas >= GAS.hypeTransfer ? gas : GAS.hypeTransfer },
    requestId,
    depositAddress: getAddress(depositAddress),
  };
}

// The deposit a sweep quote (EXACT_INPUT) asks of a wallet, checked before it is signed. The wallet
// pays exactly `amountWei`, and what arrives at `recipient` is that less Relay's fee. A fee above the
// limit is not an error: the wallet is dust, left where it is ({ dust: true }). Anything else that
// differs from what was asked throws. Relay's own gas limit is not used: the amount was computed for
// a plain transfer's gas, and the deposit is signed with that.
function sweepDepositOf(quote, { wallet, recipient, amountWei, chainId, maxFeeBps, maxFeeWei }) {
  const { data, requestId, depositAddress, details } = depositParts(quote);

  if (Number(data.chainId) !== Number(chainId)) throw new Error(`Relay returned a deposit on chain ${data.chainId}, not ${chainId}`);
  if (!same(data.from, wallet)) throw new Error(`Relay returned a deposit from another sender (${data.from}) than the wallet ${wallet}`);
  if (!same(data.to, depositAddress)) throw new Error(`Relay returned a deposit to ${data.to}, not to its deposit address ${depositAddress}`);
  if (data.data && data.data !== '0x') throw new Error('Relay asked for a deposit with calldata; only a plain transfer is sent');
  if (!same(details.recipient, recipient)) throw new Error(`Relay quoted for recipient ${details.recipient}, not ${recipient}`);
  const value = wei(data.value);
  if (value !== amountWei) throw new Error(`Relay asked for a deposit of ${value} wei, not the ${amountWei} the wallet has to send`);
  const out = wei(details.currencyOut && details.currencyOut.amount);
  if (out <= 0n) throw new Error('Relay quoted nothing to arrive');
  if (out > amountWei) throw new Error(`Relay quoted ${out} wei to arrive for a deposit of ${amountWei}`);
  const allowed = allowedFee(amountWei, maxFeeBps, maxFeeWei);
  if (amountWei - out > allowed) return { dust: true, feeWei: amountWei - out, allowedWei: allowed };
  return {
    tx: { to: getAddress(depositAddress), data: '0x', value: amountWei, gasLimit: GAS.hypeTransfer },
    requestId,
    depositAddress: getAddress(depositAddress),
    outWei: out,
  };
}

// Relay's word on a request, or null when it cannot be read right now (never a verdict).
async function readStatus(ctx, requestId) {
  try {
    const res = await ctx.fetchImpl(`${baseUrl(ctx.config)}/intents/status/v3?requestId=${encodeURIComponent(requestId)}`, { headers: headers(ctx.config) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

const unset = (reason) => reason === undefined || reason === null || reason === '' || reason === 'N/A';

function verdictOf(s) {
  if (!s) return 'pending';
  // A success is settled only once txHashes holds the fill on the destination chain.
  if (s.status === 'success') return Array.isArray(s.txHashes) && s.txHashes.length ? 'success' : 'pending';
  if (s.status === 'refund') return 'refund';
  if (s.status === 'failure' && !unset(s.refundFailReason)) return 'failure';
  return 'pending'; // waiting, depositing, pending, submitted, and a failure Relay may still retry or refund
}

// The time between one wallet's quote and the next: a minute shared evenly among
// relayWalletsPerMin wallets (4 a minute is one every 15 s), and never less than relayQuoteGapMs.
function quoteIntervalMs(config) {
  const perMin = Math.max(1, Number(config.relayWalletsPerMin ?? 4));
  return Math.max(Number(config.relayQuoteGapMs ?? 4000), Math.ceil(MINUTE / perMin));
}

// Relay rate-limits its quote API, and each wallet costs one quote. Every Relay send is paced the
// same way: wallets are quoted evenly, one every quoteIntervalMs, never in a clump. The wait counts
// from the last quote on the job's records, so the time a wallet took to be paid is part of it, and
// a resumed job keeps the rhythm of the quotes it made before.
async function paceQuotes(ctx, handle) {
  const wait = ctx.sleep || defaultSleep;
  const clock = ctx.now || Date.now;
  const last = Object.values(handle.get().data.relayResults || {})
    .map((r) => r.quotedAt)
    .filter((at) => typeof at === 'number')
    .reduce((a, b) => (b > a ? b : a), -Infinity);
  if (last === -Infinity) return;
  const until = last + quoteIntervalMs(ctx.config);
  const now = clock();
  if (until > now) await wait(until - now);
}

module.exports = { NATIVE, requestQuote, depositOf, sweepDepositOf, readStatus, verdictOf, paceQuotes, quoteIntervalMs, _private: { depositParts, allowedFee, same, wei, defaultSleep } };
