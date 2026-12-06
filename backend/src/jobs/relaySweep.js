'use strict';

// A sweep through Relay (https://relay.link): each wallet pays its HYPE to a Relay deposit address,
// and a Relay solver pays the source. On chain the source is paid by Relay, not by the wallets.
// Relay's public API still lists each wallet (`user`) and the source (`recipient`).
//
// Tokens, when the job names any, go first and directly, exactly as in jobs/sweep.js: Relay moves
// HYPE only. Then, one wallet at a time:
//   1. amount = balance - a gas reserve. Less than RELAY_SWEEP_MIN_HYPE is dust: left, and named;
//   2. quote (EXACT_INPUT: the wallet pays `amount`, the source gets it less Relay's fee), and check
//      the deposit Relay asks for before anything is signed. A fee above the limit is dust too;
//   3. record the Relay request on the job BEFORE signing, so a crash cannot lose it;
//   4. send the deposit through runStep (a mined step is skipped, a signed one resent as is);
//   5. wait until Relay reports the fill, as jobs/relayFund.js does.
// A refund goes back to the wallet that paid, so the job carries on and ends failed, naming the
// wallets to sweep again. Resume never asks for a new quote for a wallet whose deposit was mined,
// dropped, or may still land.

const { buildTransfer, GAS } = require('../montra/trade');
const { ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { feeFields } = require('../send/fees');
const { runStep } = require('./steps');
const { SCOPES, jobSource } = require('../wallets/scopes');
const { formatUnits } = require('../../../shared/units');
const { requestQuote, sweepDepositOf, readStatus, verdictOf, paceQuotes } = require('../relay/client');

const defaultSleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const hype = (weiValue) => formatUnits(BigInt(weiValue), 18, 6);

// A step runStep settles on its own: skipped (mined, dropped) or resent with its own bytes. It is
// never re-planned from the balance.
function settled(step) {
  return Boolean(step && (step.status === 'mined' || step.status === 'dropped' || ((step.status === 'signed' || step.status === 'sent') && step.raw)));
}

// Records after which this job does nothing more for the wallet's HYPE.
const FINAL = new Set(['success', 'refund', 'failure', 'dust', 'dry-run']);

// The deposit is signed for a fixed amount, so the gas must fit beside it even if the fee has risen
// by the time it is signed. Twice the gas at today's fee cap is kept back; at Elysium's fees that is
// a few hundred-thousandths of a HYPE.
const gasReserve = (fees) => GAS.hypeTransfer * fees.maxFeePerGas * 2n;

// job.data = { scope, sourceAddress, walletIds, tokens: string[], relay: true, relayResults }
// `destination` (an address) replaces the scope's source, and `beforeWallet(id)` may return the
// reason a wallet is to be left alone right now: both are the Season tab's funder sweep.
async function runRelaySweep(ctx, handle, { keystore, scope = SCOPES.launch, destination, beforeWallet }) {
  const { walletIds, tokens = [] } = handle.get().data;
  const cfg = ctx.config;
  const wait = ctx.sleep || defaultSleep;
  const clock = ctx.now || Date.now;
  const src = destination || jobSource(keystore, scope).address;
  const retries = Number(cfg.relayQuoteRetries ?? 3);
  const backoffMs = Number(cfg.relayQuoteBackoffMs ?? 10000);
  const pollMs = Number(cfg.relayStatusPollMs ?? 3000);
  const polls = Math.max(1, Math.ceil(Number(cfg.relayStatusTimeoutMs ?? 120000) / pollMs));
  const limits = { maxFeeBps: Number(cfg.relayMaxFeeBps ?? 100), maxFeeWei: BigInt(cfg.relayMaxFeeWei ?? 2_000_000_000_000_000n) };
  const minWei = BigInt(cfg.relaySweepMinWei ?? 2_000_000_000_000_000n);

  const recordFor = (walletId) => ((handle.get().data.relayResults || {})[walletId]);
  const setRecord = (walletId, patch, { replace = false } = {}) => handle.update((job) => {
    job.data.relayResults = job.data.relayResults || {};
    job.data.relayResults[walletId] = { ...(replace ? {} : job.data.relayResults[walletId] || {}), ...patch };
  });

  async function quote(wallet, amountWei) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await requestQuote(ctx, { from: wallet.address, recipient: src, amountWei, tradeType: 'EXACT_INPUT', refundTo: wallet.address });
      } catch (err) {
        if (!err.retryable || attempt >= retries) throw err;
        await wait(backoffMs * (attempt + 1));
        if (handle.shouldStop()) return null;
      }
    }
  }

  // Wait for Relay to pay the source. 'paid', 'refunded', or 'stopped' when the job was stopped.
  async function delivered(id, address) {
    const rec = recordFor(id);
    let last = null;
    for (let i = 0; i < polls; i += 1) {
      if (handle.shouldStop()) return 'stopped';
      last = await readStatus(ctx, rec.requestId);
      const verdict = verdictOf(last);
      if (verdict === 'success') {
        setRecord(id, { status: 'success', fillTxHashes: last.txHashes });
        return 'paid';
      }
      if (verdict === 'refund') {
        setRecord(id, { status: 'refund' });
        handle.log(`Relay refunded the deposit of ${address} back to that wallet (request ${rec.requestId}); it was not swept.`);
        return 'refunded';
      }
      if (verdict === 'failure') {
        setRecord(id, { status: 'failure', failReason: last.failReason, refundFailReason: last.refundFailReason });
        throw new Error(`Relay could not pay the source for ${address} and could not refund the deposit (${last.refundFailReason}). Contact Relay with request ${rec.requestId}.`);
      }
      if (i < polls - 1) await wait(pollMs);
    }
    setRecord(id, { lastStatus: last ? last.status : null });
    throw new Error(`Relay has not finished paying the source for ${address} yet (status: ${last ? last.status : 'unreadable'}, request ${rec.requestId}). Resume to check again; nothing is sent twice.`);
  }

  const refunded = []; // wallets whose deposit Relay sent back
  const note = (outcome, address) => { if (outcome === 'refunded') refunded.push(address); return outcome === 'stopped'; };

  for (const id of walletIds) {
    if (handle.shouldStop()) return;
    const wallet = keystore.signer(id);

    // Tokens first, directly: the same steps as jobs/sweep.js.
    for (const token of tokens) {
      if (handle.shouldStop()) return;
      const key = `token:${token}:${id}`;
      if (settled(handle.get().steps[key])) {
        await runStep(ctx, handle, key, { wallet, kind: 'transfer', tx: {} });
        continue;
      }
      const [bal] = await callView(ctx.read, { to: token, iface: ERC20, fn: 'balanceOf', args: [wallet.address] });
      if (bal === 0n) continue;
      const tx = buildTransfer({ token, to: src, amount: bal });
      const gas = BigInt(await ctx.read.call('eth_estimateGas', [{ from: wallet.address, to: tx.to, data: tx.data }]));
      await runStep(ctx, handle, key, { wallet, kind: 'transfer', tx: { ...tx, gasLimit: (gas * 125n) / 100n } });
    }

    if (handle.shouldStop()) return;
    const key = `hype:${id}`;
    const prior = recordFor(id);
    const step = handle.get().steps[key];

    if (settled(step)) {
      if (prior && prior.status === 'success') continue;
      if (prior && prior.status === 'refund') { refunded.push(wallet.address); continue; }
      if (prior && prior.status === 'failure') {
        throw new Error(`Relay could not pay the source for ${wallet.address} and could not refund the deposit. Contact Relay with request ${prior.requestId}.`);
      }
      const out = await runStep(ctx, handle, key, { wallet, kind: 'transfer', tx: {} });
      if (out && out.dropped) {
        handle.log(`${key} was dropped; a later job may have replaced it. Start a new sweep if the wallet still holds HYPE.`);
        continue;
      }
      if (!prior || !prior.requestId) {
        handle.log(`${wallet.address}: its deposit landed but no Relay request is on record; check the source's balance.`);
        continue;
      }
      if (out && out.hash) setRecord(id, { hash: out.hash, status: 'deposited' });
      if (note(await delivered(id, wallet.address), wallet.address)) return;
      continue;
    }
    // Nothing of this wallet's HYPE is signed. A record that is final stays; any other (a quote
    // whose deposit was refused before it left) is planned again from the balance.
    if (prior && FINAL.has(prior.status) && prior.status !== 'dry-run') {
      if (prior.status === 'refund') refunded.push(wallet.address);
      continue;
    }

    const why = beforeWallet ? await beforeWallet(id) : null;
    if (why) { handle.log(`${wallet.address} is left alone: ${why}.`); continue; }
    // Read after the token steps have landed.
    const balance = BigInt(await ctx.read.call('eth_getBalance', [wallet.address, 'latest']));
    const fees = await feeFields(ctx.read);
    const amountWei = balance - gasReserve(fees);
    const base = { walletId: id, address: wallet.address, balanceWei: balance.toString() };
    if (amountWei < minWei) {
      setRecord(id, { ...base, status: 'dust' }, { replace: true });
      if (balance > 0n) handle.log(`${wallet.address} holds ${hype(balance)} HYPE, too little to send through Relay (under ${hype(minWei)} after gas); it is left there.`);
      continue;
    }

    await paceQuotes(ctx, handle);
    if (handle.shouldStop()) return;
    const relayQuote = await quote(wallet, amountWei);
    if (!relayQuote) return; // stopped during a backoff
    const quotedAt = clock();
    const deposit = sweepDepositOf(relayQuote, { wallet: wallet.address, recipient: src, amountWei, chainId: cfg.chainId, ...limits });
    if (deposit.dust) {
      setRecord(id, { ...base, amountWei: amountWei.toString(), feeWei: deposit.feeWei.toString(), quotedAt, status: 'dust' }, { replace: true });
      handle.log(`${wallet.address}: Relay's fee for ${hype(amountWei)} HYPE is ${hype(deposit.feeWei)}, above the ${hype(deposit.allowedWei)} allowed (RELAY_MAX_FEE_BPS, RELAY_MAX_FEE_HYPE); it is left there.`);
      continue;
    }
    setRecord(id, {
      ...base,
      amountWei: amountWei.toString(),
      outWei: deposit.outWei.toString(),
      requestId: deposit.requestId,
      depositAddress: deposit.depositAddress,
      quotedAt,
      status: 'quoted',
    }, { replace: true });

    // The amount is fixed by the quote. If the fee has risen past the reserve, refuse rather than
    // sign a transfer the wallet cannot pay for; the job fails and Resume plans this wallet again.
    const depositTx = (f) => {
      if (balance < amountWei + GAS.hypeTransfer * f.maxFeePerGas) throw new Error('balance no longer covers the deposit and its gas');
      return deposit.tx;
    };
    const out = await runStep(ctx, handle, key, { wallet, kind: 'transfer', tx: depositTx });
    if (out && out.dryRun) {
      setRecord(id, { status: 'dry-run' });
      continue;
    }
    setRecord(id, { hash: out && out.hash, status: 'deposited' });
    if (note(await delivered(id, wallet.address), wallet.address)) return;
  }

  if (refunded.length) {
    throw new Error(`Relay refunded the deposit of ${refunded.join(', ')} back to ${refunded.length === 1 ? 'that wallet' : 'those wallets'}; ${refunded.length === 1 ? 'it was' : 'they were'} not swept. Start a new sweep for ${refunded.length === 1 ? 'it' : 'them'}.`);
  }
}

module.exports = { runRelaySweep };
