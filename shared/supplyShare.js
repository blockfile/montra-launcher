'use strict';
// No imports: this file also runs in the browser.

// Rounded to two decimals. Integer division alone truncates 2.2884% to 2.28.
function pctOfSupply(tokens, supply) {
  if (BigInt(supply) === 0n) return 0;
  return Math.round(Number((BigInt(tokens) * 1_000_000n) / BigInt(supply)) / 100) / 100;
}

const capFirstBuyTokens = (supply, pct) => (BigInt(supply) * BigInt(pct)) / 100n;

module.exports = { pctOfSupply, capFirstBuyTokens };
