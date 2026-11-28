'use strict';
const { MaxUint256, getAddress } = require('ethers');
const { buildHypeTransfer, buildTransfer, buildApprove, GAS } = require('../montra/trade');
const { HYPE, ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { runStep } = require('./steps');
const { SCOPES, sourceWallet } = require('../wallets/scopes');

// A step that already exists as mined, or signed/sent with its raw tx, is
// settled by runStep (skip, or resend the SAME signed tx). It must never be
// re-planned from current balances: in top-up mode the balance may already
// include this very payment, and dropping the step would strand a signed tx.
function inFlight(handle, key) {
  const s = handle.get().steps[key];
  return Boolean(s && (s.status === 'mined' || s.status === 'dropped' || ((s.status === 'signed' || s.status === 'sent') && s.raw)));
}

// runStep returns { dropped } for a step the pending-send guard dropped: say so, send nothing.
async function step(ctx, handle, key, opts) {
  const out = await runStep(ctx, handle, key, opts);
  if (out && out.dropped) handle.log(`${key} was dropped; a later job may have replaced it. Start a new fund (top up) if the wallet still needs it.`);
  return out;
}

// The wallet that pays: the scope's source. The launch scope keeps asking for the dev wallet
// directly, as it always did; the transfer scope can only ever resolve its own source role.
const sourceOf = (keystore, scope) => (scope === SCOPES.launch ? keystore.devWallet() : sourceWallet(keystore, scope));

// job.data = { quote, mode: 'exact'|'topup', approveQuote, targets: [{ walletId, address, hypeWei, quoteWei }] }
// `scope` (default launch) says whose source signs and whether the targets approve the router.
async function runFund(ctx, handle, { keystore, scope = SCOPES.launch }) {
  const { quote, mode, approveQuote, targets } = handle.get().data;
  const isErc20 = getAddress(quote) !== HYPE;
  const src = keystore.signer(sourceOf(keystore, scope).id);
  const { router } = await ctx.montra.addresses();

  for (const t of targets) {
    if (handle.shouldStop()) return;

    const hypeKey = `hype:${t.walletId}`;
    if (inFlight(handle, hypeKey)) {
      await step(ctx, handle, hypeKey, { wallet: src, kind: 'transfer', tx: {} });
    } else {
      let hype = BigInt(t.hypeWei);
      if (mode === 'topup' && hype > 0n) {
        const bal = BigInt(await ctx.read.call('eth_getBalance', [t.address, 'latest']));
        hype = hype > bal ? hype - bal : 0n;
      }
      if (hype > 0n) {
        await step(ctx, handle, hypeKey, { wallet: src, kind: 'transfer', tx: { ...buildHypeTransfer({ to: t.address, amount: hype }), gasLimit: GAS.hypeTransfer } });
      }
    }

    if (!isErc20) continue;
    if (handle.shouldStop()) return;

    const quoteKey = `quote:${t.walletId}`;
    if (inFlight(handle, quoteKey)) {
      await step(ctx, handle, quoteKey, { wallet: src, kind: 'transfer', tx: {} });
    } else {
      let amt = BigInt(t.quoteWei || '0');
      if (mode === 'topup' && amt > 0n) {
        const [bal] = await callView(ctx.read, { to: quote, iface: ERC20, fn: 'balanceOf', args: [t.address] });
        amt = amt > bal ? amt - bal : 0n;
      }
      if (amt > 0n) {
        const tx = buildTransfer({ token: quote, to: t.address, amount: amt });
        const gas = BigInt(await ctx.read.call('eth_estimateGas', [{ from: src.address, to: tx.to, data: tx.data }]));
        await step(ctx, handle, quoteKey, { wallet: src, kind: 'transfer', tx: { ...tx, gasLimit: (gas * 125n) / 100n } });
      }
    }

    // Only the launch scope trades through the router, so only it approves, whatever the job says.
    if (!(scope.approvesRouter && approveQuote)) continue;
    if (handle.shouldStop()) return;
    const approveKey = `approveQuote:${t.walletId}`;
    const wallet = keystore.signer(t.walletId);
    if (inFlight(handle, approveKey)) {
      await step(ctx, handle, approveKey, { wallet, kind: 'approval', tx: {} });
    } else {
      const [allowance] = await callView(ctx.read, { to: quote, iface: ERC20, fn: 'allowance', args: [t.address, router] });
      if (allowance < MaxUint256 / 2n) {
        await step(ctx, handle, approveKey, { wallet, kind: 'approval', tx: { ...buildApprove({ token: quote, spender: router }), gasLimit: GAS.approve } });
      }
    }
  }
}

module.exports = { runFund };
