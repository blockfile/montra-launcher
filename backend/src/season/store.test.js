'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStores } = require('./store');

const fresh = () => createStores({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'season-store-')), now: () => 1_700_000_000_000 });
const campaign = (id, extra = {}) => ({ id, kind: 'season', status: 'running', funderId: 'f1', transfers: [{ id: '1-1', walletId: `${id}-s1`, status: 'pending' }], ...extra });

test('a campaign survives a reload, and a write leaves no temp file', () => {
  const stores = fresh();
  const s = stores.storeFor('default');
  s.create(campaign('a'));
  s.updateTransfer('a', '1-1', { status: 'funded' });
  s._reset();
  assert.equal(s.get('a').transfers[0].status, 'funded');
  assert.equal(fs.existsSync(`${stores.pathFor('default')}.tmp`), false);
  assert.deepEqual(stores.userIds(), ['default']);
  assert.throws(() => s.create(campaign('a')), /already exists/);
  assert.throws(() => s.update('nope', {}), /no campaign nope/);
  assert.throws(() => s.updateTransfer('a', '9-9', {}), /no transfer 9-9/);
});

test('users are separate files', () => {
  const stores = fresh();
  stores.storeFor('alice').create(campaign('a'));
  assert.equal(stores.storeFor('bob').campaigns().length, 0);
  assert.deepEqual(stores.userIds().sort(), ['alice']);
});

test('a corrupt file is moved aside, not overwritten', () => {
  const stores = fresh();
  const file = stores.pathFor('default');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not json');
  const s = stores.storeFor('default');
  assert.deepEqual(s.campaigns(), []);
  assert.equal(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.corrupt-')).length, 1);
});

test('season campaigns claim their seeds forever; splits claim nothing', () => {
  const s = fresh().storeFor('default');
  s.create(campaign('a', { status: 'cancelled' }));
  s.create(campaign('b', { kind: 'split' }));
  assert.deepEqual([...s.claimedSeedIds()], ['a-s1']);
});

test('backups record the gap', () => {
  const s = fresh().storeFor('default');
  s.recordBackup(['w1', 'w2']);
  assert.deepEqual(s.notBackedUp(['w1', 'w2', 'w3']), ['w3']);
});

test('withdraw and super-main flags are idempotent and reversible; everSeedIds covers all three records', () => {
  const s = fresh().storeFor('default');
  s.withdraw([{ id: 'w1', address: '0x1', at: 't' }]);
  s.withdraw([{ id: 'w1', address: '0x1', at: 't2' }]);
  assert.equal(s.withdrawn().length, 1);
  s.markSuperMain([{ id: 'f1', address: '0xf', at: 't' }]);
  assert.ok(s.superMainIds().has('f1'));
  s.recordGraduated([{ id: 'g1', address: '0x9', to: 'launch', at: 't' }]);
  s.create(campaign('a'));
  assert.deepEqual([...s.everSeedIds()].sort(), ['a-s1', 'g1', 'w1']);
  s.restoreWithdrawn(['w1']);
  s.unmarkSuperMain(['f1']);
  assert.equal(s.withdrawn().length, 0);
  assert.equal(s.superMainIds().size, 0);
});
