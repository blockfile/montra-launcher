'use strict';
// A small Elysium for tests that run the real sender: nonces, receipts and block time follow
// what was sent. Every method is a fakeRpc handler, so nothing reaches the network.
//
// A send is checked the way Montra checks one (docs 2160-2240) as far as these tests need:
// - a nonce out of turn is refused nonce-low / nonce-high with `next`;
// - a swapExactIn past its deadline is refused with the Expired revert (Montra runs every
//   send once before posting it, docs 2162);
// - `onSend(rec)` may throw any other refusal (an RpcError) before the transaction is taken.
// A taken send gets a receipt at once, unless `onSend` returns { receipt: false }.
const { Transaction, keccak256, getAddress, toQuantity } = require('ethers');
const { RpcError } = require('../../src/rpc/client');
const { ROUTER, ALL_ERRORS } = require('../../src/montra/abi');
const { fakeRpc } = require('./fakeRpc');
const { ethCallHandler } = require('./ethCall');

function swapDeadline(tx) {
  try { return BigInt(ROUTER.decodeFunctionData('swapExactIn', tx.data)[0].deadline); } catch { return null; }
}

function fakeChain({ now, baseFee = 500_000_000n, contracts = {}, onSend, extra = {} } = {}) {
  const nonces = new Map(); // checksummed address -> next nonce
  const receipts = new Map();
  const sent = []; // every taken send: { at, hash, raw, tx, from }
  const attempts = []; // every eth_sendRawTransaction, taken or refused
  let number = 0x1000;
  const ts = () => Math.floor(now() / 1000);
  const receiptFor = (hash) => ({ transactionHash: hash, status: '0x1', blockNumber: toQuantity(number), gasUsed: '0x5208', logs: [] });

  const handlers = {
    eth_chainId: () => '0x1863d', // 99901
    eth_getBlockByNumber: () => ({ number: toQuantity(number), timestamp: toQuantity(ts()), baseFeePerGas: toQuantity(baseFee) }),
    eth_getTransactionCount: ([a]) => toQuantity(nonces.get(getAddress(a)) || 0),
    eth_getBalance: () => toQuantity(10n ** 21n),
    eth_estimateGas: () => toQuantity(60_000n),
    eth_getTransactionReceipt: ([h]) => receipts.get(h) || null,
    eth_getTransactionByHash: () => null,
    eth_call: ethCallHandler(contracts),
    eth_sendRawTransaction: ([raw]) => {
      const tx = Transaction.from(raw);
      const rec = { at: now(), hash: keccak256(raw), raw, tx, from: getAddress(tx.from) };
      attempts.push(rec);
      const next = nonces.get(rec.from) || 0;
      if (tx.nonce !== next) throw new RpcError({ code: -32000, message: 'nonce out of turn', data: { montra: tx.nonce < next ? 'nonce-low' : 'nonce-high', next } });
      const deadline = swapDeadline(tx);
      if (deadline !== null && BigInt(ts()) > deadline) throw new RpcError({ code: 3, message: 'execution reverted', data: ALL_ERRORS.encodeErrorResult('Expired', [deadline]) });
      const out = onSend ? onSend(rec) : null;
      sent.push(rec);
      nonces.set(rec.from, next + 1);
      number += 1;
      if (!(out && out.receipt === false)) receipts.set(rec.hash, receiptFor(rec.hash));
      return rec.hash;
    },
    ...extra,
  };
  return {
    rpc: fakeRpc(handlers), handlers, sent, attempts, receipts, nonces,
    land: (hash) => { number += 1; receipts.set(hash, receiptFor(hash)); },
  };
}

module.exports = { fakeChain };
