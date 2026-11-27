'use strict';
const { getAddress } = require('ethers');
const { QUOTE_REGISTRY, ERC20, HYPE } = require('./abi');
const { callView, callMany } = require('./call');

// Recipe: implementation-facts.md §1.7. count(), then at(i) and get(asset) for each,
// keep the entries whose .enabled is true. Native HYPE is index 0 (the zero address).
async function listQuotes(rpc, addrs) {
  const to = addrs.quoteRegistry;
  const [count] = await callView(rpc, { to, iface: QUOTE_REGISTRY, fn: 'count' });
  const n = Number(count);
  const ats = await callMany(rpc, Array.from({ length: n }, (_, i) => ({ to, iface: QUOTE_REGISTRY, fn: 'at', args: [i] })));
  const assets = ats.map((r) => getAddress(r[0]));
  const gets = await callMany(rpc, assets.map((a) => ({ to, iface: QUOTE_REGISTRY, fn: 'get', args: [a] })));
  const erc20 = assets.filter((a, i) => gets[i][0].enabled && a !== HYPE);

  const meta = await callMany(rpc, erc20.flatMap((a) => [
    { to: a, iface: ERC20, fn: 'symbol' },
    { to: a, iface: ERC20, fn: 'decimals' },
  ]));
  const quotes = [{ address: HYPE, symbol: 'HYPE', decimals: 18, native: true }];
  erc20.forEach((address, i) => {
    quotes.push({ address, symbol: meta[2 * i][0], decimals: Number(meta[2 * i + 1][0]), native: false });
  });
  return quotes;
}

module.exports = { listQuotes };
