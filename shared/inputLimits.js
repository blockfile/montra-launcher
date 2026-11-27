'use strict';
// No imports: this file also runs in the browser. Limits are Montra's site limits
// (docs/research/launch-path.md, implementation notes step 3).

const LIMITS = Object.freeze({ nameChars: 48, symbolChars: 16, descriptionChars: 600, descriptionBytes: 1200, linkChars: 256, linkBytes: 512, imageBytes: 2 * 1024 * 1024, imageMinPx: 64, supplyMin: 1e9, supplyMax: 1e15 });
const IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const LINK_KEYS = ['telegram', 'twitter', 'discord', 'website'];
const bytes = (s) => new TextEncoder().encode(s).length;

function validateLaunchInput({ name = '', symbol = '', description = '', socials = {}, supplyTokens = '' }) {
  const e = [];
  if (!name.trim()) e.push('The token needs a name.');
  if ([...name].length > LIMITS.nameChars) e.push(`The name may be at most ${LIMITS.nameChars} characters.`);
  if (!symbol.trim()) e.push('The token needs a symbol.');
  if ([...symbol].length > LIMITS.symbolChars) e.push(`The symbol may be at most ${LIMITS.symbolChars} characters.`);
  if ([...description].length > LIMITS.descriptionChars) e.push(`The description may be at most ${LIMITS.descriptionChars} characters.`);
  else if (bytes(description) > LIMITS.descriptionBytes) e.push('The description may be at most 1,200 bytes.');
  for (const k of LINK_KEYS) {
    const v = (socials[k] || '').trim();
    if (!v) continue;
    if (!/^https?:\/\//i.test(v)) e.push(`The ${k} link must start with http:// or https://.`);
    if ([...v].length > LIMITS.linkChars) e.push(`The ${k} link may be at most ${LIMITS.linkChars} characters.`);
    else if (bytes(v) > LIMITS.linkBytes) e.push(`The ${k} link may be at most ${LIMITS.linkBytes} bytes.`);
  }
  const sup = String(supplyTokens).trim();
  if (sup) {
    if (!/^\d+$/.test(sup)) e.push('Supply must be a whole number of tokens.');
    else if (Number(sup) < LIMITS.supplyMin || Number(sup) > LIMITS.supplyMax) e.push('Supply must be between 1,000,000,000 and 1,000,000,000,000,000 tokens.');
  }
  return e;
}

function validateImage({ bytes: size, type, width, height }) {
  const e = [];
  if (!IMAGE_TYPES.includes(type)) e.push('The logo must be PNG, JPEG, WebP or GIF.');
  // Fail closed: undefined, NaN or zero values must not slip past the comparisons below.
  if (!(Number.isFinite(width) && Number.isFinite(height))) e.push('The logo could not be read (no image size).');
  else if (width < LIMITS.imageMinPx || height < LIMITS.imageMinPx) e.push('The logo must be at least 64 × 64 pixels.');
  if (!(Number.isFinite(size) && size > 0)) e.push('The logo file is empty or unreadable.');
  else if (size > LIMITS.imageBytes) e.push('The logo must be 2 MB or smaller.');
  return e;
}

module.exports = { LIMITS, IMAGE_TYPES, validateLaunchInput, validateImage };
