'use strict';
// Read-only. Its RPC client refuses every send and sign method.
// Usage: npm run check:live -- [--from 0xPublicFundedAddress] [--token 0xMontraToken]
// --from only simulates (eth_call / eth_estimateGas). Never pass a wallet you hold keys for.
const config = require('../src/config');
const { createRpc } = require('../src/rpc/client');
const { loadAddresses } = require('../src/montra/registry');
const { loadMenu, findRow } = require('../src/montra/rows');
const { listQuotes } = require('../src/montra/quotes');
const L = require('../src/montra/launch');
const T = require('../src/montra/trade');
const { HYPE } = require('../src/montra/abi');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

(async () => {
  const rpc = createRpc({ url: config.readRpcUrl, allowSend: false });
  const chainId = Number(BigInt(await rpc.call('eth_chainId')));
  console.log(`chain ${chainId}${chainId === 99901 ? '' : '  <-- NOT ELYSIUM'}`);
  const health = await (await fetch(`${config.sendRpcUrl.replace(/\/+$/, '')}/health`)).json();
  console.log('rpc /health', JSON.stringify(health).slice(0, 300));
  const addrs = await loadAddresses(rpc, config.montraRegistry);
  console.log('registry', addrs);
  const menu = await loadMenu(rpc, addrs.factory);
  const on = menu.filter((r) => r.enabled);
  console.log(`menu: ${on.length} enabled rows; tiers ${[...new Set(on.map((r) => r.tierPct))].sort((a, b) => a - b).join('/')}%; windows ${[...new Set(on.map((r) => (r.window ? r.window.seconds : 0)))].join(', ')} s`);
  console.log('quotes', (await listQuotes(rpc, addrs)).map((q) => q.symbol).join(', '));
  const from = arg('--from');
  if (from) {
    try {
      const row = findRow(menu, { quote: HYPE, tierPct: 1, windowSec: 0 });
      if (!row) throw new Error('no enabled HYPE 1% row without a window');
      const params = L.buildLaunchParams({ name: 'check', symbol: 'CHK', metadataURI: 'ipfs://check', logoURI: 'ipfs://check', description: '', socials: {}, configId: row.id, supply: 0n, salt: L.newSalt(), feeRecipients: [], feeShares: [], firstBuyAmount: 0n, firstBuyMinOut: 0n });
      const sim = await L.simulateLaunch(rpc, { factory: addrs.factory, from, params, value: 0n });
      const gas = await L.estimateLaunchGas(rpc, { factory: addrs.factory, from, params, value: 0n });
      console.log('simulated launch', sim, 'gas limit', gas.toString());
    } catch (e) { console.log('simulated launch failed:', e.message); }
  }
  const token = arg('--token');
  if (token) {
    const v = await T.tokenView(rpc, addrs.lens, token);
    const out = await T.quoteExactIn(rpc, addrs.router, { key: v.key, zeroForOne: T.buyDirection(v.quoteIsCurrency0), amountIn: 10n ** 16n });
    console.log('pool key', v.key, '0.01 quote buys', out.toString());
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
