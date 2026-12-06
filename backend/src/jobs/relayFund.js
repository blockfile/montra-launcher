'use strict';

// The Transfer tab's send, through Relay (https://relay.link). For each destination the source pays
// a Relay deposit address, and a Relay solver pays the destination the exact amount asked for
// (EXACT_OUTPUT). Both ends are on Elysium and in HYPE. The Launch tab never comes here: its funding
// stays a direct transfer (jobs/fund.js).
//
// Relay's public API lists the source (`user`) and the destination (`recipient`) of every request,
// so this keeps the link off the chain only; anyone who asks Relay can see it.
//
// One wallet at a time, in order:
//   0. in Top up mode, read the wallet's balance: one already holding the amount is skipped, and
//      otherwise only what it is missing is asked for;
//   1. quote, and check the deposit Relay asks for (chain, sender, recipient, amount, fee, a plain
//      transfer to the deposit address) before anything is signed;
//   2. record the Relay request on the job BEFORE signing, so a crash cannot lose it;
//   3. send the deposit through runStep (a mined step is skipped, a signed one resent as is);
//   4. wait until Relay reports the fill. Only `success` and `refund` are final, and `failure` is
//      final only once Relay says its refund failed too (Relay's GET /intents/status/v3 docs).
// Any error ends the job as failed, as jobs/fund.js does, so Resume can carry on. Resume never asks
// for a new quote for a wallet whose deposit was mined, dropped, or may still land. A new send or
// another job's Resume to a wallet Relay may still be paying is refused by the route
// (assertNoUnfinishedRelay, below).

const { runStep } = require('./steps');
const { formatUnits } = require('../../../shared/units');
const { requestQuote, depositOf, readStatus, verdictOf, paceQuotes } = require('../relay/client');

const defaultSleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const wei = (value) => BigInt(value || 0);

// A step runStep settles on its own: skipped (mined, dropped) or resent with its own bytes.
function settled(step) {
  return Boolean(step && (step.status === 'mined' || step.status === 'dropped' || ((step.status === 'signed' || step.status === 'sent') && step.raw)));
}

async function runRelayFund(ctx, handle, { keystore, scope }) {
  const data = handle.get().data;
  const cfg = ctx.config;
  const wait = ctx.sleep || defaultSleep;
  const source = keystore.signer((scope && scope.source) || data.sourceWalletId || data.sourceAddress);
  const gapMs = Number(cfg.relayQuoteGapMs ?? 4000);
  const retries = Number(cfg.relayQuoteRetries ?? 3);
  const backoffMs = Number(cfg.relayQuoteBackoffMs ?? 10000);
  const pollMs = Number(cfg.relayStatusPollMs ?? 3000);
  const polls = Math.max(1, Math.ceil(Number(cfg.relayStatusTimeoutMs ?? 120000) / pollMs));
  const limits = { maxFeeBps: Number(cfg.relayMaxFeeBps ?? 100), maxFeeWei: BigInt(cfg.relayMaxFeeWei ?? 2_000_000_000_000_000n) };
  const perMin = Number(cfg.relayWalletsPerMin ?? 4);
  const clock = ctx.now || Date.now;

  const recordFor = (walletId) => ((handle.get().data.relayResults || {})[walletId]);
  const setRecord = (walletId, patch, { replace = false } = {}) => handle.update((job) => {
    job.data.relayResults = job.data.relayResults || {};
    job.data.relayResults[walletId] = { ...(replace ? {} : job.data.relayResults[walletId] || {}), ...patch };
  });

  async function quote(target, amountWei) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await requestQuote(ctx, { from: source.address, recipient: target.address, amountWei });
      } catch (err) {
        if (!err.retryable || attempt >= retries) throw err;
        await wait(backoffMs * (attempt + 1));
        if (handle.shouldStop()) return null;
      }
    }
  }

  // Wait for Relay to pay the destination. Returns false when the job was stopped meanwhile.
  async function delivered(target) {
    const rec = recordFor(target.walletId);
    let last = null;
    for (let i = 0; i < polls; i += 1) {
      if (handle.shouldStop()) return false;
      last = await readStatus(ctx, rec.requestId);
      const verdict = verdictOf(last);
      if (verdict === 'success') {
        setRecord(target.walletId, { status: 'success', fillTxHashes: last.txHashes });
        return true;
      }
      if (verdict === 'refund') {
        setRecord(target.walletId, { status: 'refund' });
        throw new Error(`Relay refunded the deposit for ${target.address} to the source (request ${rec.requestId}); that wallet was not paid. Resume skips it and pays the rest; start a new send for it.`);
      }
      if (verdict === 'failure') {
        setRecord(target.walletId, { status: 'failure', failReason: last.failReason, refundFailReason: last.refundFailReason });
        throw new Error(`Relay could not pay ${target.address} and could not refund the deposit (${last.refundFailReason}). Contact Relay with request ${rec.requestId}.`);
      }
      if (i < polls - 1) await wait(pollMs);
    }
    setRecord(target.walletId, { lastStatus: last ? last.status : null });
    throw new Error(`Relay has not finished paying ${target.address} yet (status: ${last ? last.status : 'unreadable'}, request ${rec.requestId}). Resume to check again; nothing is paid twice.`);
  }

  // Quotes are paced by the Relay client: a gap between them and a cap per minute.
  const pace = () => paceQuotes(ctx, handle, { first: !quoted });

  const unpaid = []; // wallets Relay refunded or failed, found on resume
  let quoted = false;

  for (const target of data.targets) {
    if (handle.shouldStop()) return;
    const key = `hype:${target.walletId}`;
    const amountWei = wei(target.hypeWei);
    if (amountWei <= 0n) continue;
    const prior = recordFor(target.walletId);
    const step = handle.get().steps[key];

    if (settled(step)) {
      if (prior && prior.status === 'success') continue;
      if (prior && (prior.status === 'refund' || prior.status === 'failure')) {
        handle.log(`${target.address}: Relay ${prior.status === 'refund' ? 'refunded' : 'failed'} its deposit (request ${prior.requestId}); it is not paid again here.`);
        unpaid.push(target.address);
        continue;
      }
      const out = await runStep(ctx, handle, key, { wallet: source, kind: 'transfer', tx: {} });
      if (out && out.dropped) {
        handle.log(`${key} was dropped; a later job may have replaced it. Start a new send if the wallet still needs it.`);
        continue;
      }
      if (!prior || !prior.requestId) {
        handle.log(`${target.address}: its deposit landed but no Relay request is on record; check the wallet's balance.`);
        continue;
      }
      if (out && out.hash) setRecord(target.walletId, { hash: out.hash, status: 'deposited' });
      if (!(await delivered(target))) return;
      continue;
    }

    // Top up: the row is what the wallet should hold, so only what it is missing is sent. The balance
    // is read before the wallet's turn in the pacing, so a wallet already full costs no wait. Until the
    // quote, only a payment from outside this app can change it: the runner lock keeps this app's
    // other jobs off these wallets, and the route refused the send if Relay may still be paying one.
    let sendWei = amountWei;
    if (data.mode === 'topup') {
      const held = wei(await ctx.read.call('eth_getBalance', [target.address, 'latest']));
      if (held >= amountWei) {
        setRecord(target.walletId, { walletId: target.walletId, address: target.address, amountWei: '0', targetWei: amountWei.toString(), heldWei: held.toString(), status: 'skipped' }, { replace: true });
        handle.log(`${target.address} already holds ${formatUnits(held, 18, 6)} HYPE, at least the ${formatUnits(amountWei, 18, 6)} to top up to; nothing is sent.`);
        continue;
      }
      sendWei = amountWei - held;
    }

    await pace();
    if (handle.shouldStop()) return;
    const relayQuote = await quote(target, sendWei);
    if (!relayQuote) return; // stopped during a backoff
    quoted = true;
    const deposit = depositOf(relayQuote, { source: source.address, recipient: target.address, amountWei: sendWei, chainId: cfg.chainId, ...limits });
    setRecord(target.walletId, {
      walletId: target.walletId,
      address: target.address,
      amountWei: sendWei.toString(),
      ...(sendWei !== amountWei ? { targetWei: amountWei.toString(), heldWei: (amountWei - sendWei).toString() } : {}),
      depositWei: deposit.tx.value.toString(),
      requestId: deposit.requestId,
      depositAddress: deposit.depositAddress,
      quotedAt: clock(),
      status: 'quoted',
    }, { replace: true });

    const out = await runStep(ctx, handle, key, { wallet: source, kind: 'transfer', tx: deposit.tx });
    if (out && out.dryRun) {
      setRecord(target.walletId, { status: 'dry-run' });
      continue;
    }
    setRecord(target.walletId, { hash: out && out.hash, status: 'deposited' });
    if (!(await delivered(target))) return;
  }

  if (unpaid.length) {
    throw new Error(`Relay refunded or failed the deposit for ${unpaid.join(', ')}; ${unpaid.length === 1 ? 'that wallet was' : 'those wallets were'} not paid. Start a new send for ${unpaid.length === 1 ? 'it' : 'them'}.`);
  }
}

// Statuses after which Relay pays a wallet nothing more for that request.
const DONE = new Set(['success', 'refund', 'failure', 'skipped', 'dry-run']);

// Relay may still pay this wallet: the deposit was mined or may still land, and the record does not
// say Relay finished. A deposit refused, reverted or dropped never reached Relay.
function mayStillPay(rec, step) {
  if (!rec || DONE.has(rec.status)) return false;
  return Boolean(step && (step.status === 'mined' || ((step.status === 'signed' || step.status === 'sent') && step.raw)));
}

/**
 * Refuse (409) a send to any of `addresses` while an earlier Relay send may still pay it: its
 * deposit landed (or may), and Relay has not reported the request paid, refunded or failed for good.
 * A deposit already on Relay's side is invisible to the pending-send guard (it was mined) and to the
 * balance (Relay has not paid yet), so without this a new send, or a top up, would pay the wallet a
 * second time once Relay fills the first. Relay is asked before refusing, so a job that cannot be
 * resumed blocks only until Relay finishes; an unreadable answer refuses. `exceptJobId` is the job
 * being resumed, whose own records are its own business.
 */
async function assertNoUnfinishedRelay(ctx, user, addresses, { exceptJobId } = {}) {
  const wanted = new Set(addresses.map((a) => String(a).toLowerCase()));
  for (const job of ctx.jobs.list(user, { limit: Infinity })) {
    if (job.type !== 'fund' || !job.data || !job.data.relay || job.id === exceptJobId) continue;
    for (const [walletId, rec] of Object.entries(job.data.relayResults || {})) {
      const target = (job.data.targets || []).find((x) => x.walletId === walletId);
      const address = (rec && rec.address) || (target && target.address);
      if (!address || !wanted.has(String(address).toLowerCase())) continue;
      if (!mayStillPay(rec, (job.steps || {})[`hype:${walletId}`])) continue;
      const now = await readStatus(ctx, rec.requestId);
      if (verdictOf(now) !== 'pending') continue;
      const next = job.status === 'running' ? 'That job is still waiting for it' : 'Resume that job to wait for it';
      throw Object.assign(new Error(`${address}: an earlier send (job ${job.id}) paid Relay a deposit for this wallet, and Relay has not reported paying it yet (request ${rec.requestId}, status ${now ? now.status : 'unreadable'}). ${next}; a new send now could pay this wallet twice.`), { status: 409 });
    }
  }
}

module.exports = { runRelayFund, assertNoUnfinishedRelay, _private: { requestQuote, depositOf, verdictOf } };
