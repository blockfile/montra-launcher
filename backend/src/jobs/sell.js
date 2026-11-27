'use strict';
// The sell job: sells pct of a token from the operator's own wallets, proceeds to the dev
// wallet by default. One sell per wallet, ever: a resume resends or skips what is on record,
// and never recomputes a percentage against a balance an earlier sell may already have spent.
const { MaxUint256 } = require('ethers');
const { ERC20 } = require('../montra/abi');
const { callView, latestBlock } = require('../montra/call');
const T = require('../montra/trade');
const { runStep, clearStep } = require('./steps');
const { expireDeadTrades, expiredOnResend } = require('./pending');

const SELL_DEADLINE_S = 20;
const RETRY_REVERTS = new Set(['TooLittleReceived', 'Expired']);
// The records that let the next wallet's sell in. Not 'signed': the sender stores it before it
// waits for its scheduler slot, so with that gate every wallet signs at once and queues, and the
// last ones reach Montra after their 20 s deadline. 'sent' is stored once Montra took the bytes,
// right after the slot, so the next sell signs at most about one slot (3.1 s) before its own.
const OPENS = new Set(['sent', 'mined', 'reverted']);
const succeeded = (r) => r.status === '0x1' || r.status === 1 || r.status === 1n || r.status === '1';
const mayBePosted = (s) => Boolean(s && (s.status === 'mined' || ((s.status === 'signed' || s.status === 'sent') && s.raw)));

// The chain's word on a recorded hash: 'mined' (recorded as such), 'reverted' (its nonce is spent
// and it can never land), or null when there is no receipt.
async function recordLanded(ctx, handle, key) {
  const s = handle.get().steps[key];
  if (!s || !s.hash) return null;
  const receipt = await ctx.read.call('eth_getTransactionReceipt', [s.hash]);
  if (!receipt) return null;
  const status = succeeded(receipt) ? 'mined' : 'reverted';
  handle.update((j) => {
    const cur = j.steps[key];
    if (cur && cur.hash === s.hash) { cur.status = status; cur.blockNumber = Number(BigInt(receipt.blockNumber ?? 0)); }
  });
  return status;
}

async function runSell(ctx, handle, { keystore }) {
  const { token, walletIds, pct, recipient, slippageBps } = handle.get().data;
  const { lens, router } = await ctx.montra.addresses();
  const view = await T.tokenView(ctx.read, lens, token);
  const devAddr = keystore.devWallet().address;
  const to = recipient === 'self' ? null : devAddr;
  // A sell left in flight past its deadline, with no receipt, can only revert: marked expired
  // (checked twice, 15 s apart), it is re-quoted and re-signed below like a refused one.
  await expireDeadTrades(ctx, handle, walletIds.map((id) => `sell:${id}`));
  // Sells enter the sender one at a time, in plan order: wallet k+1 quotes and signs only once
  // wallet k's sell has entered (see OPENS) or wallet k is finished. A wallet that throws, is
  // skipped or has nothing to sell lets the next one in as soon as its own turn has come, never
  // before (its approval and balance reads run ahead of its turn). Approvals are not gated.
  let gate = Promise.resolve();
  const results = await Promise.allSettled(walletIds.map((id) => {
    const turn = gate;
    let open;
    gate = new Promise((resolve) => { open = resolve; });
    const entered = () => { turn.then(open); };
    return (async () => {
      try {
        return await sellOne(ctx, handle, { keystore, id, token, pct, to, slippageBps, router, view, turn, entered });
      } finally {
        entered();
      }
    })();
  }));
  handle.update((j) => {
    j.data.result = walletIds.map((id, i) => {
      const s = j.steps[`sell:${id}`] || {};
      const rejected = results[i].status === 'rejected';
      const inFlight = (x) => Boolean(x && (x.status === 'signed' || x.status === 'sent') && x.raw);
      const status = rejected ? (inFlight(s) || inFlight(j.steps[`approveSell:${id}`]) ? 'unconfirmed' : 'failed')
        : s.status === 'mined' ? 'mined' : s.status === 'dropped' ? 'dropped' : 'skipped';
      return { walletId: id, status, amountIn: s.amountIn || '0', received: null, error: rejected ? results[i].reason.message : null };
    });
  });
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) throw new Error(`${failed} of ${walletIds.length} sells failed; Resume retries only those.`);
}

async function sellOne(ctx, handle, { keystore, id, token, pct, to, slippageBps, router, view, turn = Promise.resolve(), entered = () => {} }) {
  if (handle.shouldStop()) return;
  const wallet = keystore.signer(id);
  const key = `sell:${id}`;
  const approveKey = `approveSell:${id}`;
  const settleApproval = async () => {
    const out = await runStep(ctx, handle, approveKey, { wallet, kind: 'approval', tx: {} });
    if (out && out.dropped) throw new Error(`The approval for wallet ${id} was dropped by a later check; not selling.`);
  };

  // An approval that may already be posted is settled first (resent or read back), whatever the
  // allowance says now: left in flight it would block every later job from this wallet.
  const prevApproval = handle.get().steps[approveKey];
  if (prevApproval && (prevApproval.status === 'mined' || prevApproval.status === 'dropped' || mayBePosted(prevApproval))) await settleApproval();
  if (handle.shouldStop()) return;

  const recorded = handle.get().steps[key];
  const onPersist = (rec) => { if (OPENS.has(rec.status)) entered(); };

  // Mined, dropped, or bytes that may be on the wire: settle what is on record, never re-sign,
  // unless Montra answers Expired to these very bytes and they have no receipt (dead: below).
  if (recorded && (recorded.status === 'mined' || recorded.status === 'dropped' || mayBePosted(recorded))) {
    if (mayBePosted(recorded) && recorded.status !== 'mined') await turn;
    try {
      await runStep(ctx, handle, key, { wallet, kind: 'trade', tx: {}, onPersist });
      return;
    } catch (err) {
      if (!(await expiredOnResend(ctx, handle, key, recorded, err))) throw err;
      handle.log(`Wallet ${id}: Montra ran the sell ${recorded.hash} past its deadline (Expired) and it has no receipt; it can only revert, so it is re-quoted.`);
    }
  }
  // A refused or reverted step is re-signed only if its hash never landed successfully.
  if ((await recordLanded(ctx, handle, key)) === 'mined') return;

  const balanceNow = async () => (await callView(ctx.read, { to: token, iface: ERC20, fn: 'balanceOf', args: [wallet.address] }))[0];
  const bal = await balanceNow();
  let amountIn;
  if (recorded && recorded.amountIn) {
    // The amount of the first attempt stands; the percentage is not applied twice.
    amountIn = BigInt(recorded.amountIn);
    if (bal < amountIn) throw new Error(`Wallet ${id} no longer holds the ${amountIn} to sell; not selling.`);
  } else {
    amountIn = pct === 100 ? bal : (bal * BigInt(pct)) / 100n;
  }
  if (amountIn === 0n) return;

  const [allowance] = await callView(ctx.read, { to: token, iface: ERC20, fn: 'allowance', args: [wallet.address, router] });
  if (allowance < amountIn) {
    const out = await runStep(ctx, handle, approveKey, { wallet, kind: 'approval', tx: { ...T.buildApprove({ token, spender: router, amount: MaxUint256 }), gasLimit: T.GAS.approve } });
    if (out && out.dropped) throw new Error(`The approval for wallet ${id} was dropped by a later check; not selling.`);
  }

  if (handle.shouldStop()) return;
  handle.update((j) => { j.steps[key] = { ...(j.steps[key] || {}), amountIn: amountIn.toString() }; });
  // This wallet's turn: quoted and signed only now, so its deadline and minimum are the state it is sent into.
  await turn;
  const attempt = async () => {
    if (handle.shouldStop()) return null;
    const q = await T.quoteExactIn(ctx.read, router, { key: view.key, zeroForOne: T.sellDirection(view.quoteIsCurrency0), amountIn });
    const minOut = (q * BigInt(10000 - slippageBps)) / 10000n;
    if (!(minOut > 0n)) throw new Error(`The sell for wallet ${id} would have a minimum output of 0; not selling without slippage protection.`);
    const { timestamp } = await latestBlock(ctx.read);
    const tx = T.buildSell({ router, key: view.key, quoteIsCurrency0: view.quoteIsCurrency0, amountIn, minOut, recipient: to || wallet.address, deadline: timestamp + SELL_DEADLINE_S });
    return runStep(ctx, handle, key, { wallet, kind: 'trade', tx: { ...tx, gasLimit: T.GAS.swapCap }, onPersist, deadline: timestamp + SELL_DEADLINE_S });
  };
  try {
    await attempt();
  } catch (err) {
    // Re-quote and re-sign only a stale minimum or deadline, only when nothing may have been posted.
    if (!err || !err.revert || !RETRY_REVERTS.has(err.revert.name) || err.maybeSent !== false) throw err;
    const prior = handle.get().steps[key];
    const landed = await recordLanded(ctx, handle, key);
    if (landed === 'mined') return;
    if (landed === 'reverted') throw new Error(`The earlier sell for wallet ${id} (${prior.hash}) was mined but reverted; press Resume to sell again.`);
    // A sell that landed unseen would have spent the balance.
    if ((await balanceNow()) < amountIn) throw new Error(`Wallet ${id} no longer holds the amount to sell; not retrying.`);
    clearStep(handle, key);
    handle.update((j) => { j.steps[key] = { amountIn: amountIn.toString() }; });
    handle.log(`Wallet ${id}: the sell was refused (${err.revert.name}); re-quoted and re-signed once.`);
    if (handle.shouldStop()) return;
    await attempt();
  }
}

module.exports = { runSell };
