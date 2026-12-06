import units from '../../../shared/units.js';
import { MINUTE_MS } from './time.js';

const { parseUnits, formatUnits } = units;

/**
 * A split's shape: a campaign's shape with the dials turned down. A funding wallet
 * (usually a super-main) pays other funding wallets through Relay.
 *
 * ONE DAY, every target on it, no random wait before the first send: the wallets
 * being filled are about to spend through Relay themselves, so slowness buys nothing
 * here. The 4 to 8 minute spacing is for Relay's per-IP quote limit, which several
 * splits running side by side share.
 *
 * THE AMOUNT IS SIZED ON THE WORST CASE, NOT THE AVERAGE. A split hands every funder
 * a random amount inside the range, and the campaign that funder then pays costs
 * whatever its own dice roll. Sized on the average, about half the funders would draw
 * less than their campaign needs, and that fails later, one funder at a time. So the
 * minimum is: seeds x the largest amount a seed can draw, plus an allowance per seed
 * for Relay's fee and gas. What is left over stays in the funder.
 *
 * All arithmetic is in wei (BigInt); only the two amounts sent to the server are
 * decimal HYPE strings, rounded UP to six places so the minimum never falls short.
 */

/** Relay's fee and the deposit's gas, per seed a funder will feed: 0.001 HYPE. */
export const PER_SEED_OVERHEAD_WEI = 10n ** 15n;
/** The spread over the minimum, so no two funders receive the same figure: 18 %. */
export const SPREAD_PERCENT = 118n;
/** The server's own estimate of Relay's fee per transfer, used for the rough total. */
export const RELAY_FEE_ESTIMATE_WEI = 5n * 10n ** 14n;
export const SPLIT_GAP_MIN_MS = 4 * MINUTE_MS;
export const SPLIT_GAP_MAX_MS = 8 * MINUTE_MS;
export const DEFAULT_SEEDS_PER_FUNDER = 4;

const SIXTH_PLACE = 10n ** 12n;
const ceil6 = (weiValue) => ((weiValue + SIXTH_PLACE - 1n) / SIXTH_PLACE) * SIXTH_PLACE;
const hype = (weiValue) => formatUnits(weiValue, 18, 6);

/** A positive decimal HYPE string as wei, or null when it is not one. */
export function positiveWei(text) {
  const raw = String(text ?? '').trim();
  if (!/^\d+(\.\d{1,18})?$/.test(raw)) return null;
  const value = parseUnits(raw, 18);
  return value > 0n ? value : null;
}

/**
 * How much each funder receives, from what it is being filled for.
 *   seedsPer    "seed wallets each funder will feed" (default 4, at least 1)
 *   seedMax     "max HYPE per seed"; blank or invalid falls back to `fallbackMax`
 *   fallbackMax the plan's amountMax (GET /season/wallets planDefaults)
 */
export function splitSizing({ seedsPer = DEFAULT_SEEDS_PER_FUNDER, seedMax = '', fallbackMax = '0.15' } = {}) {
  const seeds = Math.max(1, Math.round(Number(seedsPer) || 0));
  const typed = positiveWei(seedMax);
  const seedMaxWei = typed ?? positiveWei(fallbackMax) ?? 0n;
  const n = BigInt(seeds);
  const perFunderWei = ceil6(n * seedMaxWei + n * PER_SEED_OVERHEAD_WEI);
  const maxWei = ceil6((perFunderWei * SPREAD_PERCENT) / 100n);
  return {
    seeds,
    seedMax: hype(seedMaxWei),
    usedFallback: typed === null,
    perFunderWei: perFunderWei.toString(),
    maxWei: maxWei.toString(),
    amountMin: hype(perFunderWei),
    amountMax: hype(maxWei),
  };
}

/** The params of a split paying `count` funders (spec section 6). */
export function splitParams(count, sizing) {
  return {
    days: 1,
    perDayMin: count,
    perDayMax: count,
    amountMin: sizing.amountMin,
    amountMax: sizing.amountMax,
    gapMinMs: SPLIT_GAP_MIN_MS,
    gapMaxMs: SPLIT_GAP_MAX_MS,
    promptStart: true,
  };
}

/**
 * The most a split of `count` funders can cost its source, near enough to warn on:
 * every funder drawing the top of the range, plus Relay's fee each. The server's
 * preview and its balance check are what decide.
 */
export function splitCeilingWei(count, sizing) {
  return (BigInt(count) * (BigInt(sizing.maxWei) + RELAY_FEE_ESTIMATE_WEI)).toString();
}

/**
 * Deal the targets across the sources round-robin, so each source pays an even share
 * and no source touches another's targets. One entry per source, in order; a source
 * can be dealt nothing when there are fewer targets than sources.
 */
export function dealRoundRobin(targets, sources) {
  const groups = sources.map((source) => ({ source, targets: [] }));
  if (!groups.length) return groups;
  targets.forEach((t, i) => groups[i % groups.length].targets.push(t));
  return groups;
}

/** "split 2026-12-06 14:05", "divide 2026-12-06 14:05 #2": a name the operator can place. */
export function splitName(kind, now = new Date(), index = null) {
  const stamp = now.toISOString().slice(0, 16).replace('T', ' ');
  return `${kind} ${stamp}${index === null ? '' : ` #${index}`}`;
}
