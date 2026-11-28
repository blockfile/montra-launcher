'use strict';

// Only 'dev' and 'bundle' are roles, and add() is the one place every wallet is
// created — generate() and importKeys() both funnel through it. An unknown role
// is refused rather than stored raw or silently turned into a bundle wallet,
// which would bypass the wallet cap.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

function freshKeystore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-roles-'));
  process.env.KEYSTORE_PATH = path.join(dir, 'wallets.json');
  process.env.KEYSTORE_PASSPHRASE = 'test-passphrase-for-roles';
  delete require.cache[require.resolve('../config')];
  delete require.cache[require.resolve('./keystore')];
  const { keystoreFor, _reset } = require('./keystore');
  _reset?.();
  return keystoreFor('default');
}

test('every declared role survives generate', () => {
  const ks = freshKeystore();
  for (const role of ['dev', 'bundle']) {
    const [made] = ks.generate(1, { role });
    assert.equal(made.role, role, `generate({role: '${role}'}) must keep the role`);
  }
});

test('an unknown role is refused by generate, importKeys and setRole', () => {
  const ks = freshKeystore();
  assert.throws(() => ks.generate(1, { role: 'nonsense' }), /unknown role "nonsense"/);
  assert.throws(() => ks.generate(1, { role: 'v2dev' }), /unknown role "v2dev"/);
  assert.throws(
    () => ks.importKeys([require('ethers').Wallet.createRandom().privateKey], { role: 'v2bundle' }),
    /unknown role "v2bundle"/
  );
  const [w] = ks.generate(1, { role: 'bundle' });
  assert.throws(() => ks.setRole(w.id, 'v2bundle'), /unknown role/);
  assert.equal(ks.list().length, 1, 'a refused role must not leave a wallet behind');
});

test('source and dest are roles; source is a singleton, dest is not', () => {
  const ks = freshKeystore();
  const [s] = ks.generate(1, { role: 'source' });
  assert.equal(s.role, 'source');
  assert.throws(() => ks.generate(1, { role: 'source' }), /a source wallet already exists/);
  const dests = ks.generate(3, { role: 'dest' });
  assert.deepEqual(dests.map((w) => w.role), ['dest', 'dest', 'dest']);
  assert.throws(() => ks.generate(1, { role: 'sourcee' }), /unknown role/);
});

test('restore refuses an archived source when a source exists', () => {
  const ks = freshKeystore();
  const [first] = ks.generate(1, { role: 'source' });
  ks.remove(first.id);
  ks.generate(1, { role: 'source' });
  const archived = ks.archived().find((w) => w.address.toLowerCase() === first.address.toLowerCase());
  assert.ok(archived, 'the removed source is archived');
  assert.throws(() => ks.restore(archived.id), /a source wallet already exists/);
});

test('devWallet and bundleWallets never return a source or dest wallet', () => {
  const ks = freshKeystore();
  ks.generate(1, { role: 'source' });
  ks.generate(2, { role: 'dest' });
  assert.throws(() => ks.devWallet(), /no dev wallet/);
  assert.equal(ks.bundleWallets().length, 0);
});
