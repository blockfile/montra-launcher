'use strict';
// The sell job: sells pct of a token from the operator's own wallets, proceeds to the dev
// wallet by default. One sell per wallet, ever: a resume resends or skips what is on record,
// and never recomputes a percentage against a balance an earlier sell may already have spent.
const { MaxUint256 } = require('ethers');
const { ERC20 } = require('../montra/abi');
const { callView, latestBlock } = require('../montra/call');
const T = require('../montra/trade');
const { runStep, clearStep } = require('./steps');

const SELL_DEADLINE_S = 20;
const RETRY_REVERTS = new Set(['TooLittleReceived', 'Expired']);
const mayBePosted = (s) => Boolean(s && (s.status === 'mined' || ((s.status === 'signed' || s.status === 'sent') && s.raw)));

async function runSell(ctx, handle, { keystore }) {
  const { token, walletIds, pct, recipient, slippageBps } = handle.get().data;
  const { lens, router } = await ctx.montra.addresses();
  const view = await T.tokenView(ctx.read, lens, token);
  const devAddr = keystore.devWallet().address;
  const to = recipient === 'self' ? null : devAddr;
  const results = await Promise.allSettled(walletIds.map((id) => sellOne(ctx, handle, { keystore, id, token, pct, to, slippageBps, router, view })));
  handle.update((j) => {
    j.data.result = walletIds.map((id, i) => {
      const s = j.steps[`sell:${id}`] || {};
      const rejected = results[i].status === 'rejected';
      const status = rejected ? (mayBePosted(s) && s.status !== 'mined' ? 'unconfirmed' : 'failed')
        : s.status === 'mined' ? 'mined' : s.status === 'dropped' ? 'dropped' : 'skipped';
      return { walletId: id, status, amountIn: s.amountIn || '0', received: null, error: rejected ? results[i].reason.message : null };
    });
  });
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) throw new Error(`${failed} of ${walletIds.length} sells failed; Resume retries only those.`);
}

async function sellOne(ctx, handle, { keystore, id, token, pct, to, slippageBps, router, view }) {
  if (handle.shouldStop()) return;
  const wallet = keystore.signer(id);
  const key = `sell:${id}`;
  const recorded = handle.get().steps[key];

  // Mined, dropped, or bytes that may be on the wire: settle what is on record, never re-sign.
  if (recorded && (recorded.status === 'mined' || recorded.status === 'dropped' || mayBePosted(recorded))) {
    await runStep(ctx, handle, key, { wallet, kind: 'trade', tx: {} });
    return;
  }
  // A refused step is re-signed only if its hash never landed.
  if (recorded && recorded.hash && (await ctx.read.call('eth_getTransactionReceipt', [recorded.hash]))) {
    throw new Error(`The earlier sell for wallet ${id} (${recorded.hash}) already landed; not selling twice.`);
  }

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
    const out = await runStep(ctx, handle, `approveSell:${id}`, { wallet, kind: 'approval', tx: { ...T.buildApprove({ token, spender: router, amount: MaxUint256 }), gasLimit: T.GAS.approve } });
    if (out && out.dropped) throw new Error(`The approval for wallet ${id} was dropped by a later check; not selling.`);
  }

  handle.update((j) => { j.steps[key] = { ...(j.steps[key] || {}), amountIn: amountIn.toString() }; });
  const attempt = async () => {
    const q = await T.quoteExactIn(ctx.read, router, { key: view.key, zeroForOne: T.sellDirection(view.quoteIsCurrency0), amountIn });
    const minOut = (q * BigInt(10000 - slippageBps)) / 10000n;
    if (!(minOut > 0n)) throw new Error(`The sell for wallet ${id} would have a minimum output of 0; not selling without slippage protection.`);
    const { timestamp } = await latestBlock(ctx.read);
    const tx = T.buildSell({ router, key: view.key, quoteIsCurrency0: view.quoteIsCurrency0, amountIn, minOut, recipient: to || wallet.address, deadline: timestamp + SELL_DEADLINE_S });
    return runStep(ctx, handle, key, { wallet, kind: 'trade', tx: { ...tx, gasLimit: T.GAS.swapCap } });
  };
  try {
    await attempt();
  } catch (err) {
    // Re-quote and re-sign only a stale minimum or deadline, only when nothing may have been posted.
    if (!err || !err.revert || !RETRY_REVERTS.has(err.revert.name) || err.maybeSent !== false) throw err;
    const prior = handle.get().steps[key];
    if (prior && prior.hash && (await ctx.read.call('eth_getTransactionReceipt', [prior.hash]))) throw new Error(`The earlier sell for wallet ${id} already landed; not selling twice.`);
    // A sell that landed unseen would have spent the balance.
    if ((await balanceNow()) < amountIn) throw new Error(`Wallet ${id} no longer holds the amount to sell; not retrying.`);
    clearStep(handle, key);
    handle.update((j) => { j.steps[key] = { amountIn: amountIn.toString() }; });
    handle.log(`Wallet ${id}: the sell was refused (${err.revert.name}); re-quoted and re-signed once.`);
    await attempt();
  }
}

module.exports = { runSell };
