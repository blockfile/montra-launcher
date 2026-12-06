'use strict';

// Which wallets a request works on. The Launch tab's dev wallet funds its bundle
// wallets; the Transfer tab's source wallet sends to its destination wallets. The two
// scopes share no role, so a request in one cannot name a wallet of the other — the
// isolation is a property of these four strings, enforced on the server.
//
// `routes` lists how a scope's fund and sweep may travel; the first is what a request that names
// none gets. `direct` is a plain transfer (jobs/fund.js, jobs/sweep.js); `relay` goes through Relay
// (jobs/relayFund.js, jobs/relaySweep.js). The launch scope offers both for both. The transfer
// scope's send is Relay only, and its sweep direct only.

const SCOPES = Object.freeze({
  launch: Object.freeze({ name: 'launch', source: 'dev', targets: 'bundle', approvesRouter: true, routes: Object.freeze({ fund: Object.freeze(['direct', 'relay']), sweep: Object.freeze(['direct', 'relay']) }) }),
  transfer: Object.freeze({ name: 'transfer', source: 'source', targets: 'dest', approvesRouter: false, routes: Object.freeze({ fund: Object.freeze(['relay']), sweep: Object.freeze(['direct']) }) }),
});

const fail = (status, message) => Object.assign(new Error(message), { status });

/** The scope a request names. Missing means launch, so older callers keep their meaning. */
function scopeOf(name) {
  if (name === undefined || name === null || name === '') return SCOPES.launch;
  if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(SCOPES, name)) return SCOPES[name];
  throw fail(400, `scope must be "launch" or "transfer" (got "${String(name)}")`);
}

/**
 * How a fund or a sweep (`kind`) in this scope travels: the route the request names, or the
 * scope's first when it names none. A route that is not a route is a 400, and so is one the scope
 * does not offer.
 */
function routeOf(scope, kind, name) {
  const offered = scope.routes[kind];
  if (name === undefined || name === null || name === '') return offered[0];
  if (name !== 'direct' && name !== 'relay') throw fail(400, `route must be "direct" or "relay" (got "${String(name)}")`);
  if (!offered.includes(name)) {
    const what = kind === 'fund' ? 'send' : 'sweep';
    throw fail(400, name === 'relay'
      ? `the ${scope.name} scope's ${what} does not go through Relay`
      : `the ${scope.name} scope's ${what} goes through Relay only; it has no direct route`);
  }
  return name;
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

module.exports = { SCOPES, scopeOf, routeOf, sourceWallet, jobSource, targetWallets, rolesOf };
