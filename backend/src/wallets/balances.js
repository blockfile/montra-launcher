'use strict';
const { getAddress } = require('ethers');
const { ERC20 } = require('../montra/abi');
const { callMany } = require('../montra/call');

// Results are keyed by the address strings the caller passed, so a caller can
// look its own strings up whatever their casing. Throws if any balance read fails:
// a wallet that could not be read must never show as 0.
async function balancesOf(rpc, addresses, { tokens = [] } = {}) {
  const addrs = addresses.map(getAddress);
  const hype = addrs.length
    ? await rpc.batch(addrs.map((a) => ({ method: 'eth_getBalance', params: [a, 'latest'] })))
    : [];
  const calls = [];
  for (const t of tokens) for (const a of addrs) calls.push({ to: t, iface: ERC20, fn: 'balanceOf', args: [a] });
  const toks = calls.length ? await callMany(rpc, calls) : [];
  const out = {};
  addresses.forEach((a, i) => {
    if (hype[i].error) throw hype[i].error;
    out[a] = { hype: BigInt(hype[i].result), tokens: {} };
  });
  tokens.forEach((t, ti) => addresses.forEach((a, ai) => { out[a].tokens[t] = BigInt(toks[ti * addrs.length + ai][0]); }));
  return out;
}

module.exports = { balancesOf };
