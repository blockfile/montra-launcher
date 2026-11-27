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
