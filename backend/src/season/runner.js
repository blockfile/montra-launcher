'use strict';

// The campaign runner: reads a plan (plan.js) off the store (store.js), sends what is due through
// Relay, and writes down what happened, for up to ninety days, across restarts.
//
// What keeps it from losing or doubling money:
//   - All state is on disk. The in-memory job holds a timer and an in-flight flag, nothing else.
//   - One running campaign per funder, and one piece of work at a time per campaign: two sends from
//     one wallet at once would share a nonce.
//   - The Relay request is recorded on the transfer before anything is signed, and the signed bytes
//     are recorded before they are sent (ctx.sender's persist). A try after a crash, or after a
//     send whose outcome is unknown, resends those bytes; it never asks for a new quote.
//   - A seed is `funded` only when Relay reports the fill. A mined deposit is `deposited`.
//   - A dry run ends `simulated`, never `funded`, and a campaign is never resumed in the other mode.
//   - Two failure counters. Per transfer: 3 failed attempts and it is `abandoned`. Per campaign: 3
//     failures in a row and it is `halted`. A Relay quote refusal that says "later" (429, 5xx,
//     unreachable) is neither: the transfer waits and is tried again.
//   - Overdue transfers are spread into the future with fresh gaps, never sent in a burst.
//   - One Relay quote at a time for the whole tab, spaced by quoteIntervalMs.
//
// Everything read out of the store is the store's live object: every write goes through
// store.update / store.updateTransfer.

const { keystoreFor: defaultKeystoreFor } = require('../wallets/keystore');
const { requestQuote, depositOf, readStatus, verdictOf, quoteIntervalMs } = require('../relay/client');
const { formatUnits } = require('../../../shared/units');
const plan = require('./plan');
const rng = require('./rng');
const { ROLES } = require('./roles');

const MAX_ATTEMPTS = 3;
const HALT_AFTER_CONSECUTIVE_FAILURES = 3;
const FILL_CHECK_MS = 60_000;
const BACKOFF_START_MS = 60_000;
const BACKOFF_MAX_MS = 10 * 60_000;
const RECEIPT_WATCH_MS = 30 * 60_000;
const STOPPED = new Set(['paused', 'halted', 'cancelled']);
const MAX_TIMER_MS = 2 ** 31 - 1;
const HOUR_MS = 3_600_000;

// Refused before the bytes left, or mined and reverted: these bytes can never pay, so the next
// try may ask for a new quote. Anything else may still land, and keeps its step.
const DEAD = new Set(['permanent', 'revert', 'funds', 'barred', 'exhausted', 'never-resend', 'off']);

const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const iso = (ms) => new Date(ms).toISOString();
const hype = (weiValue) => formatUnits(BigInt(weiValue), 18, 6);
const errorMessage = (err) => (err && (err.shortMessage || err.reason || err.message)) || String(err);
const label = (campaign, id) => (campaign && (campaign.name || campaign.id)) || id;
const kindOf = (campaign) => campaign.kind || 'season';
const resendable = (step) => Boolean(step && (step.status === 'signed' || step.status === 'sent') && step.raw);
const live = (t) => t.status === 'pending' || t.status === 'deposited';
// A pending transfer whose signed bytes may still land. While its campaign is stopped nothing is
// resent, but the chain is asked about them for a while (RECEIPT_WATCH_MS), so a deposit that did
// land is followed to its fill instead of being forgotten.
const watched = (t) => t.status === 'pending' && resendable(t.step) && !t.step.gaveUp;
const workAt = (t, checksOnly = false) => (t.status === 'deposited' ? t.checkAt || 0 : checksOnly ? t.step.checkAt || 0 : t.dueAt);

function humanGap(ms) {
  if (ms >= plan.DAY_MS) return `${(ms / plan.DAY_MS).toFixed(1)} days`;
  if (ms >= HOUR_MS) return `${(ms / HOUR_MS).toFixed(1)} hours`;
  return `${Math.max(1, Math.round(ms / 60_000))} minutes`;
}

function gapRange(campaign) {
  const params = campaign.params || {};
  const min = Number(params.gapMinMs);
  const max = Number(params.gapMaxMs);
  const gapMinMs = Number.isFinite(min) && min > 0 ? min : plan.DEFAULTS.gapMinMs;
  return { gapMinMs, gapMaxMs: Number.isFinite(max) && max >= gapMinMs ? max : gapMinMs };
}

// A fresh gap from the campaign's own range, reproducible from its seed and a tag.
function gapFor(campaign, tag) {
  const { gapMinMs, gapMaxMs } = gapRange(campaign);
  const r = rng.make(`${campaign.seed || campaign.id}:${tag}`);
  return Math.max(1, Math.round(gapMinMs + r.next() * (gapMaxMs - gapMinMs)));
}

// The earliest transfer that needs work. While a campaign is paused, halted or cancelled only
// checks count (a fill, or the receipt of bytes that may have left): they send nothing, and a
// deposit already made must still be accounted for.
function nextWork(campaign, { checksOnly = false } = {}) {
  let next = null;
  for (const t of campaign.transfers || []) {
    if (!live(t) || (checksOnly && t.status !== 'deposited' && !watched(t))) continue;
    if (!next || workAt(t, checksOnly) < workAt(next, checksOnly)) next = t;
  }
  return next;
}

function tally(campaign) {
  const counts = { total: 0, pending: 0, deposited: 0, funded: 0, abandoned: 0, simulated: 0 };
  for (const t of campaign.transfers || []) {
    counts.total += 1;
    if (counts[t.status] !== undefined) counts[t.status] += 1;
  }
  return counts;
}

function byStartedAt(a, b) {
  const at = Date.parse(a.startedAt || a.createdAt || '') || 0;
  const bt = Date.parse(b.startedAt || b.createdAt || '') || 0;
  return at !== bt ? at - bt : String(a.id).localeCompare(String(b.id));
}

// ctx: { config, sender, fetchImpl, now, sleep }. stores: season/store.js createStores().
function createSeasonRunner({ ctx, stores, keystoreFor = defaultKeystoreFor, activityFor = null, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout }) {
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const sleep = ctx.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const jobs = new Map(); // "<user>:<campaign>" -> { userId, campaignId, timer, inFlight, backoffMs }
  const key = (userId, campaignId) => `${userId}:${campaignId}`;
  const storeOf = (userId) => stores.storeFor(userId);
  const dryRun = () => Boolean(ctx.config.dryRun);

  function log(userId, summary, detail = {}) {
    try {
      const activity = activityFor || require('../store/activity').activityFor;
      activity(userId).record('season', summary, detail);
    } catch (err) {
      console.error(`[season] could not record activity for ${userId}: ${errorMessage(err)}; ${summary}`);
    }
  }

  // ── the tab-wide quote slot ────────────────────────────────────────────────────────────────
  let quoteTail = Promise.resolve();
  let lastQuoteAt = -Infinity;
  function quoteSlot() {
    const turn = quoteTail.then(async () => {
      const until = lastQuoteAt + quoteIntervalMs(ctx.config);
      if (until > now()) await sleep(until - now());
      lastQuoteAt = now();
    });
    quoteTail = turn.catch(() => {});
    return turn;
  }

  // ── jobs and timers ────────────────────────────────────────────────────────────────────────
  function jobFor(userId, campaignId) {
    const k = key(userId, campaignId);
    if (!jobs.has(k)) jobs.set(k, { userId, campaignId, timer: null, inFlight: false, backoffMs: 0 });
    return jobs.get(k);
  }

  function forget(userId, campaignId) {
    const k = key(userId, campaignId);
    const job = jobs.get(k);
    if (!job) return;
    if (job.timer) clearTimeoutFn(job.timer);
    job.timer = null;
    if (!job.inFlight) jobs.delete(k);
  }

  function statusOf(userId, campaignId) {
    const c = storeOf(userId).get(campaignId);
    if (!c) return null;
    const job = jobs.get(key(userId, campaignId));
    const next = nextWork(c, { checksOnly: c.status !== 'running' });
    return {
      id: c.id,
      name: c.name || c.id,
      kind: kindOf(c),
      status: c.status,
      dryRun: Boolean(c.dryRun),
      funderId: c.funderId,
      funderAddress: c.funderAddress || null,
      ...tally(c),
      consecutiveFailures: c.consecutiveFailures || 0,
      nextDueAt: next ? workAt(next, c.status !== 'running') : null,
      startedAt: c.startedAt || null,
      completedAt: c.completedAt || null,
      haltedAt: c.haltedAt || null,
      haltReason: c.haltReason || null,
      pausedAt: c.pausedAt || null,
      pauseReason: c.pauseReason || null,
      cancelledAt: c.cancelledAt || null,
      relayWait: c.relayWait || null,
      armed: Boolean(job && job.timer),
      inFlight: Boolean(job && job.inFlight),
      seed: c.seed,
      params: c.params,
      totalWei: c.totalWei,
      createdAt: c.createdAt || null,
    };
  }

  // Give every overdue pending transfer a fresh time, strictly increasing from now.
  function reslotOverdue(userId, campaignId) {
    const store = storeOf(userId);
    const c = store.get(campaignId);
    if (!c) return { count: 0, gapMs: 0 };
    const at = now();
    const overdue = c.transfers.filter((t) => t.status === 'pending' && t.dueAt <= at && !resendable(t.step)).sort((a, b) => a.dueAt - b.dueAt);
    // One transfer that is merely due is the ordinary case, not a backlog.
    if (overdue.length < 2 && !(overdue.length === 1 && at - overdue[0].dueAt > FILL_CHECK_MS)) return { count: 0, gapMs: 0 };
    const moving = new Set(overdue.map((t) => t.id));
    const taken = new Set(c.transfers.filter((t) => t.status === 'pending' && !moving.has(t.id)).map((t) => t.dueAt));
    let cursor = at;
    overdue.map((t) => t.id).forEach((id, i) => {
      cursor += gapFor(c, `reslot:${at}:${id}:${i}`);
      while (taken.has(cursor)) cursor += 1;
      taken.add(cursor);
      store.updateTransfer(campaignId, id, { dueAt: cursor });
    });
    return { count: overdue.length, gapMs: at - overdue[0].dueAt, oldestDueAt: overdue[0].dueAt };
  }

  function reslotOne(c, transfer, attemptNo) {
    const taken = new Set(c.transfers.filter((t) => t.status === 'pending' && t.id !== transfer.id).map((t) => t.dueAt));
    let at = now() + gapFor(c, `retry:${transfer.id}:${attemptNo}`);
    while (taken.has(at)) at += 1;
    return at;
  }

  function arm(userId, campaignId) {
    const existing = jobs.get(key(userId, campaignId));
    if (existing && existing.timer) { clearTimeoutFn(existing.timer); existing.timer = null; }
    const store = storeOf(userId);
    let c = store.get(campaignId);
    if (!c) { forget(userId, campaignId); return null; }
    const running = c.status === 'running';
    const watching = STOPPED.has(c.status);
    if (!running && !watching) { forget(userId, campaignId); return null; }

    if (running) {
      const spread = reslotOverdue(userId, campaignId);
      if (spread.count) {
        log(userId, `"${label(c, campaignId)}" fell ${humanGap(spread.gapMs)} behind; ${spread.count} overdue transfer(s) were given new times instead of being sent at once`, { campaignId, reslotted: spread.count, gapMs: spread.gapMs });
      }
      c = store.get(campaignId);
    }
    const next = nextWork(c, { checksOnly: !running });
    if (!next) {
      if (running) complete(userId, campaignId);
      else forget(userId, campaignId);
      return null;
    }
    const job = jobFor(userId, campaignId);
    job.nextDueAt = workAt(next, !running);
    job.timer = setTimeoutFn(async () => {
      job.timer = null;
      try {
        await fire(userId, campaignId);
      } catch (err) {
        safeHalt(userId, campaignId, errorMessage(err));
      }
    }, Math.min(MAX_TIMER_MS, Math.max(0, workAt(next, !running) - now())));
    if (job.timer && typeof job.timer.unref === 'function') job.timer.unref();
    return job;
  }

  function complete(userId, campaignId) {
    const store = storeOf(userId);
    const c = store.get(campaignId);
    if (!c || c.status === 'complete') return;
    forget(userId, campaignId);
    store.update(campaignId, { status: 'complete', completedAt: iso(now()), relayWait: null });
    const counts = tally(c);
    log(userId, `"${label(c, campaignId)}" complete: ${c.dryRun ? `${counts.simulated} simulated (dry run)` : `${counts.funded}/${counts.total} wallet(s) funded`}`, { campaignId, ...counts });
  }

  function halt(userId, campaignId, reason) {
    const store = storeOf(userId);
    const c = store.get(campaignId);
    if (!c) return;
    forget(userId, campaignId);
    store.update(campaignId, { status: 'halted', haltedAt: iso(now()), haltReason: reason });
    log(userId, `"${label(c, campaignId)}" halted: ${reason}`, { campaignId, reason, ...tally(c) });
  }

  // A halt that cannot throw: it runs where a throw would be an unhandled rejection.
  function safeHalt(userId, campaignId, reason) {
    try {
      halt(userId, campaignId, reason);
    } catch (err) {
      try { forget(userId, campaignId); } catch { /* nothing left to fall back to */ }
      console.error(`[season] campaign ${campaignId} stopped but could not be marked halted: ${errorMessage(err)}. Why it stopped: ${reason}. Check its last transfer on chain before resuming.`);
    }
  }

  // ── one piece of work ──────────────────────────────────────────────────────────────────────
  function funderSigner(userId, c) {
    const ks = keystoreFor(userId);
    const wallet = ks.walletsWithRole(ROLES.funder).find((w) => w.id === c.funderId);
    if (!wallet) throw new Error(`funding wallet ${c.funderId} is not a funder wallet in this keystore`);
    if (c.funderAddress && wallet.address.toLowerCase() !== String(c.funderAddress).toLowerCase()) {
      throw new Error(`funding wallet ${c.funderId} has another address than the one this campaign was started with`);
    }
    return ks.signer(c.funderId);
  }

  function onFunded(userId, campaignId, transferId, status) {
    const store = storeOf(userId);
    store.updateTransfer(campaignId, transferId, { status: 'funded', fundedAt: iso(now()), fillTxHashes: status.txHashes, checkAt: null });
    store.update(campaignId, { consecutiveFailures: 0 });
    const c = store.get(campaignId);
    const t = c.transfers.find((x) => x.id === transferId);
    const counts = tally(c);
    log(userId, `"${label(c, campaignId)}" funded ${counts.funded}/${counts.total}: ${t.address} (${t.amount} HYPE)`, { campaignId, transferId, walletId: t.walletId, address: t.address, amount: t.amount, requestId: t.requestId });
  }

  // A failed attempt: counted on the transfer and on the campaign. `clear` drops the request and
  // the step, so the next try asks for a new quote; without it the same bytes are resent.
  function onFailure(userId, campaignId, transferId, err, { clear }) {
    const store = storeOf(userId);
    const c = store.get(campaignId);
    const t = c.transfers.find((x) => x.id === transferId);
    if (!t) return;
    const message = errorMessage(err);
    const attempts = [...(t.attempts || []), { at: iso(now()), error: message }];
    const patch = { attempts, checkAt: null };
    if (clear) Object.assign(patch, { step: null, requestId: null, depositAddress: null, depositWei: null, quotedAt: null, sentAt: null });
    // A transfer whose bytes may still land is never given up on: abandoning it would leave a
    // deposit that could arrive with nobody watching for it.
    if (attempts.length >= MAX_ATTEMPTS && clear) {
      patch.status = 'abandoned';
      patch.abandonedAt = iso(now());
    } else {
      patch.status = 'pending';
      patch.dueAt = reslotOne(c, t, attempts.length);
    }
    store.updateTransfer(campaignId, transferId, patch);
    const consecutiveFailures = (c.consecutiveFailures || 0) + 1;
    store.update(campaignId, { consecutiveFailures });
    log(userId, `"${label(c, campaignId)}" transfer to ${t.address} failed (attempt ${attempts.length}/${MAX_ATTEMPTS})${patch.status === 'abandoned' ? ', abandoned' : ', will be tried again'}: ${message}`, { campaignId, transferId, walletId: t.walletId, address: t.address, attempt: attempts.length, status: patch.status, consecutiveFailures, error: message });
    // Only a running campaign halts: a refund seen while paused or cancelled must not change that.
    if (c.status === 'running' && consecutiveFailures >= HALT_AFTER_CONSECUTIVE_FAILURES) halt(userId, campaignId, `${HALT_AFTER_CONSECUTIVE_FAILURES} failures in a row; the last: ${message}`);
  }

  // Relay said "later" to a quote. No attempt is used; the transfer waits.
  function onRelayLater(userId, campaignId, transferId, err) {
    const store = storeOf(userId);
    const job = jobFor(userId, campaignId);
    job.backoffMs = job.backoffMs ? Math.min(BACKOFF_MAX_MS, job.backoffMs * 2) : BACKOFF_START_MS;
    const c = store.get(campaignId);
    const taken = new Set(c.transfers.filter((t) => t.status === 'pending' && t.id !== transferId).map((t) => t.dueAt));
    let at = now() + job.backoffMs;
    while (taken.has(at)) at += 1;
    store.updateTransfer(campaignId, transferId, { dueAt: at });
    const first = !c.relayWait;
    store.update(campaignId, { relayWait: { since: (c.relayWait && c.relayWait.since) || iso(now()), error: errorMessage(err), retryAt: at } });
    if (first) log(userId, `"${label(c, campaignId)}" is waiting for Relay (${errorMessage(err)}); it will try again, and no attempt is used`, { campaignId, transferId });
  }

  // Ask Relay what became of a deposited transfer.
  async function checkFill(userId, campaignId, transferId) {
    const store = storeOf(userId);
    const t = store.get(campaignId).transfers.find((x) => x.id === transferId);
    const status = await readStatus(ctx, t.requestId);
    const verdict = verdictOf(status);
    if (verdict === 'success') return onFunded(userId, campaignId, transferId, status);
    if (verdict === 'refund') {
      return onFailure(userId, campaignId, transferId, new Error(`Relay refunded the deposit to the funder (request ${t.requestId})`), { clear: true });
    }
    if (verdict === 'failure') {
      // The deposit is with Relay and it could neither pay nor refund. This transfer is over; the
      // campaign stops so the operator sees it.
      const message = `Relay could not pay ${t.address} and could not refund the deposit (${status.refundFailReason}). Contact Relay with request ${t.requestId}.`;
      store.updateTransfer(campaignId, transferId, { status: 'abandoned', abandonedAt: iso(now()), checkAt: null, attempts: [...(t.attempts || []), { at: iso(now()), error: message }] });
      if (store.get(campaignId).status === 'running') return halt(userId, campaignId, message);
      log(userId, `"${label(store.get(campaignId), campaignId)}": ${message}`, { campaignId, transferId });
      return undefined;
    }
    store.updateTransfer(campaignId, transferId, { checkAt: now() + FILL_CHECK_MS, lastStatus: status ? status.status : null });
    return undefined;
  }

  // The campaign is stopped and this transfer's bytes may have left. Nothing is sent: the chain is
  // asked whether they landed. Landed: the deposit is followed to its fill. Reverted: the bytes are
  // dead. Neither, for RECEIPT_WATCH_MS: stop asking; a resume resends them.
  async function watchReceipt(userId, campaignId, transferId) {
    const store = storeOf(userId);
    const t = store.get(campaignId).transfers.find((x) => x.id === transferId);
    const receipt = await ctx.read.call('eth_getTransactionReceipt', [t.step.hash]);
    if (receipt) {
      const ok = receipt.status === '0x1' || receipt.status === 1 || receipt.status === 1n;
      if (!ok) {
        store.updateTransfer(campaignId, transferId, { step: null, requestId: null, depositAddress: null, depositWei: null, quotedAt: null });
        return;
      }
      store.updateTransfer(campaignId, transferId, { step: { ...t.step, status: 'mined' }, status: 'deposited', sentAt: iso(now()), checkAt: now() });
      await checkFill(userId, campaignId, transferId);
      return;
    }
    const since = t.step.watchedSince || now();
    store.updateTransfer(campaignId, transferId, { step: { ...t.step, watchedSince: since, ...(now() - since >= RECEIPT_WATCH_MS ? { gaveUp: true } : { checkAt: now() + FILL_CHECK_MS }) } });
  }

  async function sendDeposit(userId, campaignId, transferId) {
    const store = storeOf(userId);
    const c = store.get(campaignId);
    let t = c.transfers.find((x) => x.id === transferId);
    const wallet = funderSigner(userId, c);
    const persist = async (rec) => {
      const step = { status: rec.status, hash: rec.hash, nonce: rec.nonce };
      if (rec.raw !== undefined) step.raw = rec.raw;
      if (rec.dryRun) step.dryRun = true;
      store.updateTransfer(campaignId, transferId, { step });
    };

    let out;
    if (t.step && t.step.status === 'mined') {
      out = { hash: t.step.hash }; // mined before a crash; only the status was not written
    } else if (resendable(t.step)) {
      out = await ctx.sender.resend({ address: wallet.address, raw: t.step.raw, hash: t.step.hash, nonce: t.step.nonce, kind: 'transfer', persist });
    } else {
      const amountWei = BigInt(t.amountWei);
      await quoteSlot();
      const after = store.get(campaignId);
      if (!after || after.status !== 'running') return; // paused or cancelled while waiting its turn
      const quote = await requestQuote(ctx, { from: wallet.address, recipient: t.address, amountWei, tradeType: 'EXACT_OUTPUT', refundTo: wallet.address });
      const job = jobs.get(key(userId, campaignId));
      if (job) job.backoffMs = 0;
      if (after.relayWait) store.update(campaignId, { relayWait: null });
      const deposit = depositOf(quote, {
        source: wallet.address,
        recipient: t.address,
        amountWei,
        chainId: ctx.config.chainId,
        maxFeeBps: Number(ctx.config.relayMaxFeeBps ?? 100),
        maxFeeWei: BigInt(ctx.config.relayMaxFeeWei ?? 2_000_000_000_000_000n),
      });
      // On record before anything is signed.
      store.updateTransfer(campaignId, transferId, { requestId: deposit.requestId, depositAddress: deposit.depositAddress, depositWei: deposit.tx.value.toString(), quotedAt: now(), step: null });
      out = await ctx.sender.send({ wallet, tx: deposit.tx, kind: 'transfer', persist });
    }

    if (out && out.dryRun) {
      store.updateTransfer(campaignId, transferId, { status: 'simulated' });
      store.update(campaignId, { consecutiveFailures: 0 });
      return;
    }
    t = store.get(campaignId).transfers.find((x) => x.id === transferId);
    if (!t.requestId) {
      // Cannot happen through this file (the request is written first); never guess a fill.
      throw Object.assign(new Error(`the deposit to ${t.address} landed but no Relay request is on record; check that wallet by hand`), { keepStep: true });
    }
    store.updateTransfer(campaignId, transferId, { status: 'deposited', sentAt: iso(now()), checkAt: now() });
    await checkFill(userId, campaignId, transferId);
  }

  async function fire(userId, campaignId) {
    const job = jobs.get(key(userId, campaignId));
    if (!job || job.inFlight) return;
    const store = storeOf(userId);
    const c = store.get(campaignId);
    if (!c) return;
    const running = c.status === 'running';
    if (!running && !STOPPED.has(c.status)) return;
    const t = nextWork(c, { checksOnly: !running });
    if (!t) {
      if (running) complete(userId, campaignId);
      else forget(userId, campaignId);
      return;
    }
    const transferId = t.id;
    const wasPending = t.status === 'pending';

    job.inFlight = true;
    try {
      try {
        if (wasPending && !running) await watchReceipt(userId, campaignId, transferId);
        else if (wasPending) await sendDeposit(userId, campaignId, transferId);
        else await checkFill(userId, campaignId, transferId);
      } catch (err) {
        try {
          if (wasPending && !running) store.updateTransfer(campaignId, transferId, { step: { ...store.get(campaignId).transfers.find((x) => x.id === transferId).step, checkAt: now() + FILL_CHECK_MS } });
          else if (wasPending && err && err.retryable) onRelayLater(userId, campaignId, transferId, err);
          else {
            const cur = store.get(campaignId).transfers.find((x) => x.id === transferId);
            // Bytes that may still land keep their step. Everything else starts over with a new quote.
            const maybeLands = Boolean(err && (err.keepStep || (err.name === 'SendError' && err.maybeSent && err.action !== 'reverted')))
              || (resendable(cur.step) && !(err && err.name === 'SendError' && (DEAD.has(err.action) || err.action === 'reverted')));
            onFailure(userId, campaignId, transferId, err, { clear: !maybeLands });
          }
        } catch (bookErr) {
          safeHalt(userId, campaignId, `${errorMessage(err)} (and the attempt could not be recorded: ${errorMessage(bookErr)})`);
        }
      }
    } finally {
      job.inFlight = false;
    }
    arm(userId, campaignId);
  }

  // ── invariants ─────────────────────────────────────────────────────────────────────────────
  function assertFunderFree(userId, campaignId, funderId) {
    const clash = storeOf(userId).running().find((c) => c.id !== campaignId && c.funderId === funderId);
    if (clash) throw conflict(`funding wallet ${funderId} is already running campaign "${label(clash, clash.id)}"; one running campaign per funding wallet`);
  }

  function assertSeedsUnclaimed(store, campaign) {
    if (kindOf(campaign) !== 'season') return;
    const claimed = store.claimedSeedIds();
    const taken = [...new Set(campaign.transfers.map((t) => t.walletId))].filter((id) => claimed.has(id));
    if (taken.length) throw conflict(`${taken.length} wallet(s) are already claimed by another campaign: ${taken.slice(0, 5).join(', ')}${taken.length > 5 ? ', ...' : ''}. A seed is funded once, from one place.`);
  }

  function assertSameMode(c) {
    if (Boolean(c.dryRun) !== dryRun()) {
      throw conflict(`campaign "${label(c, c.id)}" was started ${c.dryRun ? 'as a dry run' : 'live'} and the server is now ${dryRun() ? 'in dry-run mode' : 'live'}; it is not continued in the other mode`);
    }
  }

  // ── the public surface ─────────────────────────────────────────────────────────────────────
  // Create and start a campaign built by campaigns.js: { id, name, kind, funderId, funderAddress,
  // seed, params, transfers, byDay, totalWei }.
  function start(userId, campaign) {
    if (!campaign || !campaign.id) throw badRequest('a campaign with an id is required');
    if (!campaign.funderId) throw badRequest(`campaign ${campaign.id} has no funding wallet`);
    const store = storeOf(userId);
    assertFunderFree(userId, campaign.id, campaign.funderId);
    const at = iso(now());
    const created = JSON.parse(JSON.stringify({
      ...campaign,
      kind: kindOf(campaign),
      dryRun: dryRun(),
      status: 'running',
      createdAt: at,
      startedAt: at,
      completedAt: null,
      haltedAt: null,
      haltReason: null,
      pausedAt: null,
      pauseReason: null,
      cancelledAt: null,
      relayWait: null,
      consecutiveFailures: 0,
    }));
    // Re-checked here, right before the write: the claim has to hold at the moment it is made.
    assertSeedsUnclaimed(store, created);
    store.create(created);
    const counts = tally(created);
    log(userId, `"${label(created, created.id)}" started${created.dryRun ? ' (dry run)' : ''}: ${counts.pending} transfer(s) scheduled, ${hype(created.totalWei)} HYPE`, { campaignId: created.id, funderId: created.funderId, kind: created.kind, ...counts });
    arm(userId, created.id);
    return statusOf(userId, created.id);
  }

  function need(userId, campaignId) {
    const c = storeOf(userId).get(campaignId);
    if (!c) throw Object.assign(new Error(`no campaign ${campaignId}`), { status: 404 });
    return c;
  }

  function pause(userId, campaignId) {
    const c = need(userId, campaignId);
    if (c.status === 'cancelled') throw conflict(`campaign "${label(c, campaignId)}" was cancelled`);
    if (c.status !== 'running') return statusOf(userId, campaignId);
    storeOf(userId).update(campaignId, { status: 'paused', pausedAt: iso(now()), pauseReason: null });
    log(userId, `"${label(c, campaignId)}" paused with ${tally(c).pending} transfer(s) left`, { campaignId });
    arm(userId, campaignId); // only checks from here
    return statusOf(userId, campaignId);
  }

  function resume(userId, campaignId) {
    const c = need(userId, campaignId);
    if (c.status === 'cancelled') throw conflict(`campaign "${label(c, campaignId)}" was cancelled and cannot be resumed`);
    if (c.status === 'complete') throw conflict(`campaign "${label(c, campaignId)}" is already complete`);
    assertSameMode(c);
    if (c.status === 'running') { arm(userId, campaignId); return statusOf(userId, campaignId); }
    assertFunderFree(userId, campaignId, c.funderId);
    storeOf(userId).update(campaignId, { status: 'running', pausedAt: null, pauseReason: null, haltedAt: null, haltReason: null, consecutiveFailures: 0 });
    log(userId, `"${label(c, campaignId)}" resumed with ${tally(c).pending} transfer(s) left`, { campaignId });
    arm(userId, campaignId);
    return statusOf(userId, campaignId);
  }

  function cancel(userId, campaignId) {
    const c = need(userId, campaignId);
    if (c.status === 'complete') throw conflict(`campaign "${label(c, campaignId)}" is already complete`);
    if (c.status !== 'cancelled') {
      storeOf(userId).update(campaignId, { status: 'cancelled', cancelledAt: iso(now()) });
      log(userId, `"${label(c, campaignId)}" cancelled with ${tally(c).pending} transfer(s) unsent`, { campaignId });
    }
    arm(userId, campaignId); // only fill checks from here
    return statusOf(userId, campaignId);
  }

  // Boot: re-arm what was running. Never fatal, never a burst.
  function resumeAll() {
    const resumed = [];
    const parked = [];
    for (const userId of stores.userIds()) {
      let all;
      try { all = storeOf(userId).campaigns(); } catch { continue; }
      const holders = new Map();
      for (const c of all.filter((x) => x.status === 'running').sort(byStartedAt)) {
        const park = (reason) => {
          storeOf(userId).update(c.id, { status: 'paused', pausedAt: iso(now()), pauseReason: reason });
          log(userId, `"${label(c, c.id)}" was not resumed at start-up: ${reason}`, { campaignId: c.id });
          arm(userId, c.id);
          parked.push(statusOf(userId, c.id));
        };
        if (Boolean(c.dryRun) !== dryRun()) { park(`it was started ${c.dryRun ? 'as a dry run' : 'live'} and the server is now ${dryRun() ? 'in dry-run mode' : 'live'}`); continue; }
        if (holders.has(c.funderId)) { park(`funding wallet ${c.funderId} is already running campaign "${holders.get(c.funderId)}"`); continue; }
        holders.set(c.funderId, label(c, c.id));
        arm(userId, c.id);
        resumed.push(statusOf(userId, c.id));
      }
      // Deposits made by a campaign since paused, halted or cancelled are still watched to their fill.
      for (const c of all.filter((x) => STOPPED.has(x.status))) {
        if (!jobs.has(key(userId, c.id))) arm(userId, c.id);
      }
    }
    return { resumed, parked };
  }

  function stop() {
    for (const job of jobs.values()) { if (job.timer) clearTimeoutFn(job.timer); job.timer = null; }
    jobs.clear();
  }

  return { start, pause, resume, cancel, resumeAll, status: statusOf, stop, _jobs: jobs };
}

module.exports = {
  createSeasonRunner, MAX_ATTEMPTS, HALT_AFTER_CONSECUTIVE_FAILURES, FILL_CHECK_MS,
  _private: { gapFor, nextWork, tally, byStartedAt, humanGap },
};
