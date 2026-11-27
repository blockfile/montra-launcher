'use strict';
const { buildTransfer, GAS } = require('../montra/trade');
const { ERC20 } = require('../montra/abi');
const { callView } = require('../montra/call');
const { feeFields } = require('../send/fees');
const { runStep } = require('./steps');

// A step that is mined, dropped, or signed/sent with its raw tx is settled by
// runStep (skip, or resend the SAME signed bytes). It must never be re-planned
// from current balances: a landed-but-unrecorded sweep would otherwise be
// planned again, or a resend replaced by a fresh signature.
function inFlight(handle, key) {
  const s = handle.get().steps[key];
  return Boolean(s && (s.status === 'mined' || s.status === 'dropped' || ((s.status === 'signed' || s.status === 'sent') && s.raw)));
}

// job.data = { walletIds, tokens: string[] }
async function runSweep(ctx, handle, { keystore }) {
  const { walletIds, tokens = [] } = handle.get().data;
  const dev = keystore.devWallet().address;
  for (const id of walletIds) {
    if (handle.shouldStop()) return;
    const wallet = keystore.signer(id);

    for (const token of tokens) {
      if (handle.shouldStop()) return;
      const key = `token:${token}:${id}`;
      if (inFlight(handle, key)) {
        await runStep(ctx, handle, key, { wallet, kind: 'transfer', tx: {} });
        continue;
      }
      const [bal] = await callView(ctx.read, { to: token, iface: ERC20, fn: 'balanceOf', args: [wallet.address] });
      if (bal === 0n) continue;
      const tx = buildTransfer({ token, to: dev, amount: bal });
      const gas = BigInt(await ctx.read.call('eth_estimateGas', [{ from: wallet.address, to: tx.to, data: tx.data }]));
      await runStep(ctx, handle, key, { wallet, kind: 'transfer', tx: { ...tx, gasLimit: (gas * 125n) / 100n } });
    }

    if (handle.shouldStop()) return;
    const hypeKey = `hype:${id}`;
    if (inFlight(handle, hypeKey)) {
      await runStep(ctx, handle, hypeKey, { wallet, kind: 'transfer', tx: {} });
      continue;
    }
    // Read after the token steps have landed.
    const balance = BigInt(await ctx.read.call('eth_getBalance', [wallet.address, 'latest']));
    const fees = await feeFields(ctx.read);
    if (balance - GAS.hypeTransfer * fees.maxFeePerGas <= 0n) continue;
    // The sender passes the exact fee fields it signs with, on every (re-)sign, so the
    // wallet ends at ~0 and never short. If the fee rose since the check, refuse
    // rather than sign a negative value; the job fails and can be resumed.
    const sweepTx = (f) => {
      const value = balance - GAS.hypeTransfer * f.maxFeePerGas;
      if (value <= 0n) throw new Error('balance no longer covers gas');
      return { to: dev, data: '0x', value, gasLimit: GAS.hypeTransfer };
    };
    await runStep(ctx, handle, hypeKey, { wallet, kind: 'transfer', tx: sweepTx });
  }
}

module.exports = { runSweep };
