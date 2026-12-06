import { HOUR_MS, MINUTE_MS } from './time.js';

/**
 * The plan form and the server's params, and the way between them.
 *
 * The server speaks milliseconds for gaps and decimal HYPE strings for amounts
 * (`amountMin`, `amountMax`). The form shows a gap as a number and a unit, minutes
 * or hours, because "240 minutes" is not how anybody thinks of four hours.
 */

export const UNIT_MS = { min: MINUTE_MS, h: HOUR_MS };

/** What the form holds before the server's defaults arrive: nothing it would have to invent. */
export const EMPTY_FORM = {
  name: '',
  days: '',
  perDayMin: '',
  perDayMax: '',
  amountMin: '',
  amountMax: '',
  gapMin: '',
  gapMinUnit: 'min',
  gapMax: '',
  gapMaxUnit: 'h',
};

/** A gap in ms as { value, unit }: whole hours read as hours, anything else as minutes. */
export function gapField(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return { value: '', unit: 'min' };
  if (n >= HOUR_MS && n % HOUR_MS === 0) return { value: String(n / HOUR_MS), unit: 'h' };
  return { value: String(Math.round((n / MINUTE_MS) * 100) / 100), unit: 'min' };
}

/** { value, unit } back to whole milliseconds; NaN when the value is not a number. */
export function gapMs(value, unit) {
  if (value === '' || value === null || value === undefined) return NaN;
  const n = Number(value);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * (UNIT_MS[unit] || MINUTE_MS));
}

/** The form fields for a server params object (planDefaults, or a campaign's params). */
export function formFromParams(p = {}) {
  const lo = gapField(p.gapMinMs);
  const hi = gapField(p.gapMaxMs);
  return {
    days: p.days === undefined ? '' : String(p.days),
    perDayMin: p.perDayMin === undefined ? '' : String(p.perDayMin),
    perDayMax: p.perDayMax === undefined ? '' : String(p.perDayMax),
    amountMin: p.amountMin === undefined ? '' : String(p.amountMin),
    amountMax: p.amountMax === undefined ? '' : String(p.amountMax),
    gapMin: lo.value,
    gapMinUnit: lo.unit,
    gapMax: hi.value,
    gapMaxUnit: hi.unit,
  };
}

/** The params the form describes. The server validates; this only converts. */
export function paramsFromForm(form) {
  return {
    days: Number(form.days),
    perDayMin: Number(form.perDayMin),
    perDayMax: Number(form.perDayMax),
    amountMin: String(form.amountMin ?? '').trim(),
    amountMax: String(form.amountMax ?? '').trim(),
    gapMinMs: gapMs(form.gapMin, form.gapMinUnit),
    gapMaxMs: gapMs(form.gapMax, form.gapMaxUnit),
  };
}

/**
 * The first thing wrong with the form that the console can name without the server,
 * or '' when there is none. Not the guard: the server refuses on its own.
 */
export function formProblem(form, limits) {
  const p = paramsFromForm(form);
  const whole = (n) => Number.isInteger(n);
  if (!whole(p.days) || p.days < 1) return 'days must be a whole number, 1 or more';
  if (!whole(p.perDayMin) || !whole(p.perDayMax) || p.perDayMin < 1) return 'the per-day counts must be whole numbers, 1 or more';
  if (p.perDayMin > p.perDayMax) return 'the per-day minimum cannot exceed the maximum';
  if (!/^\d+(\.\d{1,18})?$/.test(p.amountMin) || !/^\d+(\.\d{1,18})?$/.test(p.amountMax)) return 'the amounts must be numbers of HYPE';
  if (Number(p.amountMin) > Number(p.amountMax)) return 'the amount minimum cannot exceed the maximum';
  if (!Number.isFinite(p.gapMinMs) || !Number.isFinite(p.gapMaxMs)) return 'the gaps must be numbers';
  if (p.gapMinMs > p.gapMaxMs) return 'the gap minimum cannot exceed the maximum';
  if (limits) {
    if (limits.days && (p.days < limits.days[0] || p.days > limits.days[1])) return `days must be between ${limits.days[0]} and ${limits.days[1]}`;
    if (limits.perDay && p.perDayMax > limits.perDay[1]) return `at most ${limits.perDay[1]} wallets a day`;
    if (limits.gapMs && (p.gapMinMs < limits.gapMs[0] || p.gapMaxMs > limits.gapMs[1])) return 'gaps must be between 1 minute and 24 hours';
  }
  return '';
}

/** How many wallets one campaign of this shape may hold: [days * perDayMin, days * perDayMax]. */
export function campaignRange(form) {
  const p = paramsFromForm(form);
  return [p.days * p.perDayMin, p.days * p.perDayMax];
}
