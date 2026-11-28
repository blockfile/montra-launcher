'use strict';

// Which wallets a request works on. The Launch tab's dev wallet funds its bundle
// wallets; the Transfer tab's source wallet sends to its destination wallets. The two
// scopes share no role, so a request in one cannot name a wallet of the other — the
// isolation is a property of these four strings, enforced on the server.
//
// The launch scope pays its targets directly from the dev wallet (jobs/fund.js). The transfer
// scope's send goes through Relay (jobs/relayFund.js). Both scopes sweep directly back to the source.

const SCOPES = Object.freeze({
  launch: Object.freeze({ name: 'launch', source: 'dev', targets: 'bundle', approvesRouter: true }),
  transfer: Object.freeze({ name: 'transfer', source: 'source', targets: 'dest', approvesRouter: false }),
});

const fail = (status, message) => Object.assign(new Error(message), { status });

/** The scope a request names. Missing means launch, so older callers keep their meaning. */
function scopeOf(name) {
  if (name === undefined || name === null || name === '') return SCOPES.launch;
  if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(SCOPES, name)) return SCOPES[name];
  throw fail(400, `scope must be "launch" or "transfer" (got "${String(name)}")`);
}

/** The scope's source wallet, or a 404 that says which one is missing. */
function sourceWallet(ks, scope) {
  const w = ks.walletWithRole(scope.source);
  if (!w) throw fail(404, `no ${scope.source} wallet yet — generate or import one first`);
  return w;
}

/**
 * The wallet a job signs from (fund) or sweeps back to: the scope's source. The launch scope keeps
 * asking for the dev wallet directly, as it always did; the transfer scope can only ever resolve
 * its own source role, so it can never fall through to the dev wallet.
 */
function jobSource(ks, scope) {
  return scope === SCOPES.launch ? ks.devWallet() : sourceWallet(ks, scope);
}

function targetWallets(ks, scope) {
  return ks.walletsWithRole(scope.targets);
}

function rolesOf(scope) {
  return [scope.source, scope.targets];
}

module.exports = { SCOPES, scopeOf, sourceWallet, jobSource, targetWallets, rolesOf };
