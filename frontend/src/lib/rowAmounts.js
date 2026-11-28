import units from '../../../shared/units.js';

const { parseUnits } = units;

/**
 * Per-row decimal inputs as base-unit strings. An empty entry is '0'; one that
 * cannot be parsed also counts as skipped ('0'), never a throw.
 */
export function toBaseUnits(values, decimals = 18) {
  return (Array.isArray(values) ? values : []).map((v) => {
    try {
      return parseUnits(String(v || '0').trim() || '0', decimals).toString();
    } catch {
      return '0';
    }
  });
}
