'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { balancesOf } = require('./balances');
const { ERC20 } = require('../montra/abi');
const { fakeRpc } = require('../../test/helpers/fakeRpc');
const { ethCallHandler } = require('../../test/helpers/ethCall');

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';
const TOK = '0x00000000000000000000000000000000000000d1';

test('HYPE and token balances for many wallets in batched calls', async () => {
  const rpc = fakeRpc({
    eth_getBalance: ([addr]) => (addr.toLowerCase() === A ? '0x10' : '0x20'),
    eth_call: ethCallHandler({ [TOK]: { iface: ERC20, fns: { balanceOf: ([who]) => [who.toLowerCase() === A ? 5n : 7n] } } }),
  });

  const out = await balancesOf(rpc, [A, B], { tokens: [TOK] });
  assert.equal(out[A].hype, 16n);
  assert.equal(out[B].hype, 32n);
  assert.equal(out[A].tokens[TOK], 5n);
  assert.equal(out[B].tokens[TOK], 7n);
});

test('no tokens means no eth_call', async () => {
  const rpc = fakeRpc({ eth_getBalance: () => '0x1' });
  const out = await balancesOf(rpc, [A]);
  assert.equal(out[A].hype, 1n);
  assert.equal(rpc.calls.filter((c) => c.method === 'eth_call').length, 0);
});
