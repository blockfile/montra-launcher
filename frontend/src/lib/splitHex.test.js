import test from 'node:test';
import assert from 'node:assert/strict';
import { splitHex } from './splitHex.js';

const addr = '0x' + 'ab'.repeat(20);
const hash = '0x' + 'Cd'.repeat(32);

test('an address mid-sentence is split out', () => {
  assert.deepEqual(splitHex(`Address copied — ${addr} ok`), [
    { text: 'Address copied — ', hex: false },
    { text: addr, hex: true },
    { text: ' ok', hex: false },
  ]);
});

test('a 66-char hash is one hex segment', () => {
  assert.equal(hash.length, 66);
  assert.deepEqual(splitHex(hash), [{ text: hash, hex: true }]);
});

test('two hex runs in one string', () => {
  const r = splitHex(`${addr} -> ${hash}`);
  assert.deepEqual(r.filter((x) => x.hex).map((x) => x.text), [addr, hash]);
  assert.equal(r.map((x) => x.text).join(''), `${addr} -> ${hash}`);
});

test('no hex at all is a single plain segment', () => {
  assert.deepEqual(splitHex('nothing here'), [{ text: 'nothing here', hex: false }]);
});

test('empty string gives no segments', () => {
  assert.deepEqual(splitHex(''), []);
});

test('a short 0x12 is not data', () => {
  assert.deepEqual(splitHex('code 0x12 failed'), [{ text: 'code 0x12 failed', hex: false }]);
});
