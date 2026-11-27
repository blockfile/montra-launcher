'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateLaunchInput, validateImage, LIMITS } = require('./inputLimits');

const ok = { name: 'Token', symbol: 'TKN', description: '', socials: {}, supplyTokens: '' };

test('a minimal launch is valid', () => assert.deepEqual(validateLaunchInput(ok), []));

test('name, symbol and description limits', () => {
  assert.match(validateLaunchInput({ ...ok, name: '' }).join(), /name/i);
  assert.match(validateLaunchInput({ ...ok, name: 'x'.repeat(LIMITS.nameChars + 1) }).join(), /48/);
  assert.match(validateLaunchInput({ ...ok, symbol: 'x'.repeat(17) }).join(), /16/);
  assert.match(validateLaunchInput({ ...ok, description: 'x'.repeat(601) }).join(), /600/);
  // 301 four-byte emoji: 301 characters (under 600) but 1,204 bytes (over 1,200).
  assert.match(validateLaunchInput({ ...ok, description: '😀'.repeat(301) }).join(), /1,200 bytes/);
});

test('links must be http(s) and within 256 characters', () => {
  assert.match(validateLaunchInput({ ...ok, socials: { website: 'javascript:alert(1)' } }).join(), /http/);
  assert.match(validateLaunchInput({ ...ok, socials: { twitter: 'https://x.com/' + 'a'.repeat(260) } }).join(), /256/);
  assert.deepEqual(validateLaunchInput({ ...ok, socials: { telegram: 'https://t.me/x' } }), []);
});

test('supply is empty (default) or a whole number from 1e9 to 1e15', () => {
  assert.deepEqual(validateLaunchInput({ ...ok, supplyTokens: '1000000000' }), []);
  assert.match(validateLaunchInput({ ...ok, supplyTokens: '999' }).join(), /supply/i);
  assert.match(validateLaunchInput({ ...ok, supplyTokens: '1.5e9' }).join(), /whole/i);
});

test('image type, size and dimensions', () => {
  assert.deepEqual(validateImage({ bytes: 1000, type: 'image/png', width: 64, height: 64 }), []);
  assert.match(validateImage({ bytes: 1000, type: 'image/svg+xml', width: 64, height: 64 }).join(), /PNG/);
  assert.match(validateImage({ bytes: LIMITS.imageBytes + 1, type: 'image/png', width: 64, height: 64 }).join(), /2 MB/);
  assert.match(validateImage({ bytes: 1000, type: 'image/png', width: 63, height: 64 }).join(), /64/);
});

test('an unreadable image fails closed, not open', () => {
  const png = { type: 'image/png' };
  assert.match(validateImage({ ...png, bytes: 1000, width: undefined, height: 64 }).join(), /could not be read/);
  assert.match(validateImage({ ...png, bytes: 1000, width: 64, height: undefined }).join(), /could not be read/);
  assert.match(validateImage({ ...png, bytes: 1000, width: NaN, height: 64 }).join(), /could not be read/);
  assert.match(validateImage({ ...png, bytes: 0, width: 64, height: 64 }).join(), /empty or unreadable/);
  assert.match(validateImage({ ...png, width: 64, height: 64 }).join(), /empty or unreadable/);
  assert.deepEqual(validateImage({ ...png, bytes: 1000, width: 64, height: 64 }), []);
});
