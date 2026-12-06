'use strict';

// Building a campaign from a request: every guard that must hold before money is committed, then
// the plan, regenerated here from the seed and params (a transfer list from the browser is never
// trusted). The runner (runner.js) starts what this returns.

const crypto = require('crypto');
const plan = require('./plan');
const rng = require('./rng');
const { ROLES } = require('./roles');
const { GAS } = require('../montra/trade');
const { feeFields } = require('../send/fees');
const { formatUnits } = require('../../../shared/units');

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const hype = (weiValue) => formatUnits(BigInt(weiValue), 18, 6);
const KINDS = new Set(['season', 'split']);

function params400(raw) {
  try { return plan.normaliseParams(raw); } catch (err) { throw badRequest(err.message); }
}

// The wallets a campaign pays, in request order, de-duplicated and checked. Omitted: every
// unclaimed seed (season), or every funder but the source (split).
function targetsOf(ks, store, { kind, funderId, walletIds }) {
  const role = kind === 'split' ? ROLES.funder : ROLES.seed;
  const pool = new Map(ks.walletsWithRole(role).map((w) => [w.id, w]));
  const claimed = store.claimedSeedIds();
  let ids;
  if (walletIds === undefined || walletIds === null) {
    // A withdrawn seed is set aside: it is funded only when a request names it.
    const withdrawn = store.withdrawnSeedIds();
    ids = [...pool.keys()].filter((id) => (kind === 'split' ? id !== funderId : !claimed.has(id) && !withdrawn.has(id)));
  } else {
    if (!Array.isArray(walletIds)) throw badRequest('walletIds must be a list of wallet ids');
    ids = [...new Set(walletIds.map(String))];
    const strangers = ids.filter((id) => !pool.has(id));
    if (strangers.length) throw badRequest(`${strangers.length} wallet(s) are not ${role} wallets: ${strangers.slice(0, 5).join(', ')}`);
  }
  if (kind === 'split' && ids.includes(funderId)) throw badRequest('a split cannot pay its own source');
  if (kind === 'season') {
    const taken = ids.filter((id) => claimed.has(id));
    if (taken.length) throw conflict(`${taken.length} wallet(s) are already claimed by a campaign: ${taken.slice(0, 5).join(', ')}. A seed is funded once, from one place.`);
  }
  if (!ids.length) throw badRequest(kind === 'split' ? 'there is no other funding wallet to pay' : 'there are no unclaimed seed wallets; generate some first');
  return ids.map((id) => pool.get(id));
}

// What one transfer's gas may cost: a plain transfer at twice today's fee cap.
async function gasPerTransfer(ctx) {
  const fees = await feeFields(ctx.read);
  return GAS.hypeTransfer * fees.maxFeePerGas * 2n;
}

// The plan a request describes, with nothing written. `now` anchors the schedule.
//   input: { kind?, funderId?, walletIds?, params?, seed? }
async function preview(ctx, { ks, store }, input, { now }) {
  const kind = input.kind || 'season';
  if (!KINDS.has(kind)) throw badRequest('kind must be season or split');
  const params = params400(input.params || {});
  const seed = input.seed === undefined || input.seed === null || input.seed === '' ? rng.newSeed() : String(input.seed);
  if (!/^[0-9a-f]{32}$/.test(seed)) throw badRequest('seed must be 32 hex characters');
  const targets = targetsOf(ks, store, { kind, funderId: input.funderId, walletIds: input.walletIds });
  const walletIds = targets.map((w) => w.id);
  const check = plan.feasible(walletIds.length, params);
  const base = { kind, seed, params, walletIds, feasible: check };
  if (!check.ok) return { ...base, byDay: [], totalWei: '0', cost: null, transfers: [] };
  const addresses = Object.fromEntries(targets.map((w) => [w.id, w.address]));
  const made = plan.generate({ walletIds, addresses, params, seed, now });
  const cost = plan.estimateCost(made.transfers, { gasWei: await gasPerTransfer(ctx) });
  return { ...base, byDay: made.byDay, totalWei: made.totalWei, cost, transfers: made.transfers };
}

// Every start guard, then the campaign the runner is to start. Reads the funder's balance.
//   input: { name, seed, funderId, kind?, walletIds?, params }
async function build(ctx, { ks, store }, input, { now }) {
  const name = String(input.name ?? '').trim();
  if (!name) throw badRequest('a campaign needs a name');
  if (name.length > 80) throw badRequest('the name is at most 80 characters');
  if (!input.seed) throw badRequest('a seed is required: preview the plan first, and start the plan you saw');
  const kind = input.kind || 'season';
  if (!KINDS.has(kind)) throw badRequest('kind must be season or split');
  const funder = ks.walletsWithRole(ROLES.funder).find((w) => w.id === input.funderId);
  if (!funder) throw badRequest('funderId must be one of your funding wallets');

  const made = await preview(ctx, { ks, store }, { ...input, kind }, { now });
  // Every wallet about to receive money must have its key exported first: a seed nobody can sign
  // for is money gone.
  const unprotected = store.notBackedUp(made.walletIds);
  if (unprotected.length) {
    throw conflict(`${unprotected.length} of the ${made.walletIds.length} wallet(s) have no key backup on record. Export their keys first; a campaign does not fund a wallet whose key was never saved.`);
  }
  if (!made.feasible.ok) throw badRequest(made.feasible.reason);

  const balance = BigInt(await ctx.read.call('eth_getBalance', [funder.address, 'latest']));
  if (balance < BigInt(made.cost.totalWei)) {
    throw badRequest(`the funding wallet holds ${hype(balance)} HYPE and this campaign needs about ${hype(made.cost.totalWei)} (${hype(made.cost.depositsWei)} to the wallets, ${hype(made.cost.feesWei)} Relay fees, ${hype(made.cost.gasWei)} gas)`);
  }
  return {
    id: crypto.randomBytes(8).toString('hex'),
    name,
    kind,
    funderId: funder.id,
    funderAddress: funder.address,
    seed: made.seed,
    params: made.params,
    transfers: made.transfers,
    byDay: made.byDay,
    totalWei: made.totalWei,
    cost: made.cost,
  };
}

module.exports = { preview, build, targetsOf, gasPerTransfer };
