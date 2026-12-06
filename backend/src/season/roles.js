'use strict';

// The two wallet roles the Season tab owns. No other tab's scope (wallets/scopes.js) names them,
// so no Launch or Transfer route can resolve a funder or a seed, and the season routes resolve
// nothing else.
//   funder  pays for campaigns. Several: campaigns run side by side, one per funder.
//   seed    a fresh wallet. Receives exactly one transfer, then sits and ages.
// Both strings are in ROLES in wallets/keystore.js; neither is a singleton.

const ROLES = { funder: 'funder', seed: 'seed' };

const isSeasonRole = (role) => role === ROLES.funder || role === ROLES.seed;
const funders = (ks) => ks.walletsWithRole(ROLES.funder);
const seeds = (ks) => ks.walletsWithRole(ROLES.seed);

module.exports = { ROLES, isSeasonRole, funders, seeds };
