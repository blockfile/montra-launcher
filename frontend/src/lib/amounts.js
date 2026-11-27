import units from '../../../shared/units.js';
const { formatUnits } = units;

/** A wei-string balance as a short decimal, or a dash when it was not read. */
export function showUnits(wei, decimals = 18, places = 6) {
  if (wei === undefined || wei === null || wei === '') return '—';
  return formatUnits(wei, decimals, places);
}

export const isPositive = (wei) => wei !== undefined && wei !== null && wei !== '' && BigInt(wei) > 0n;
