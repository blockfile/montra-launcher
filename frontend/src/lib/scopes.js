// The frontend's copy of the backend's scopes (backend/src/wallets/scopes.js). The
// server enforces the isolation; this only decides which role a panel creates, which
// scope it sends, and where it keeps its saved job ids. Launch keeps the keys it
// always had, so a launch job saved before this change is still found.
//
// `routes` mirrors the backend's: how a scope's fund and sweep may travel, the first being what the
// server uses when a request names none. A panel shows a Route choice only where there are two.

export const SCOPES = Object.freeze({
  launch: Object.freeze({
    name: 'launch',
    source: 'dev',
    targets: 'bundle',
    approvesRouter: true,
    routes: Object.freeze({ fund: Object.freeze(['direct', 'relay']), sweep: Object.freeze(['direct', 'relay']) }),
    jobKeys: Object.freeze({ fund: 'montra-launcher.fundJob', sweep: 'montra-launcher.sweepJob' }),
  }),
  transfer: Object.freeze({
    name: 'transfer',
    source: 'source',
    targets: 'dest',
    approvesRouter: false,
    routes: Object.freeze({ fund: Object.freeze(['relay']), sweep: Object.freeze(['direct']) }),
    jobKeys: Object.freeze({ fund: 'montra-launcher.transfer.fundJob', sweep: 'montra-launcher.transfer.sweepJob' }),
  }),
});

/** A scope by name; anything unknown is launch, the console's original meaning. */
export function scopeOf(name) {
  return name === 'transfer' ? SCOPES.transfer : SCOPES.launch;
}
