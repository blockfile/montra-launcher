'use strict';

// Every pons / Robinhood Chain reference must be gone from code and config.
// docs/ is exempt: it records where this port came from.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'docs', 'dist', 'data', 'logs', '.superpowers', '.playwright-mcp']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|xlsx)$/i;
const BANNED = [/\bpons\b/i, /ponsfamily/i, /pons[-_]?launcher/i, /robinhood/i, /rhbond/i, /\b4663\b/, /\bweth\b/i];

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(full);
    } else {
      yield full;
    }
  }
}

test('no pons / Robinhood Chain leftovers outside docs/', () => {
  const hits = [];
  for (const file of walk(ROOT)) {
    if (file === __filename || BINARY.test(file) || path.basename(file) === 'package-lock.json') continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (BANNED.some((re) => re.test(line))) hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('the guard itself catches a banned string', () => {
  assert.ok(BANNED.some((re) => re.test('the pons launcher')));
  assert.ok(!BANNED.some((re) => re.test('a responsive response')));
});
