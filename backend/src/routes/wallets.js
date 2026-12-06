'use strict';

const express = require('express');
const { Wallet, isAddress, getAddress } = require('ethers');
const { keystoreFor } = require('../wallets/keystore');
const { balancesOf } = require('../wallets/balances');
const { activityFor, viewFor } = require('../store/activity');
const users = require('../users/users');
const { requireApiKey, requireAuthConfigured } = require('../middleware/auth');

const { scopeOf, rolesOf } = require('../wallets/scopes');

const WALLET_ROLES = new Set(['dev', 'bundle', 'source', 'dest']);
const NATIVE = '0x0000000000000000000000000000000000000000';

// What a full backup holds, per scope, in the same words as the console's dialog
// (frontend/src/components/backupScope.js). Neither file is the whole account:
// each names the other tab's wallets as missing, so nobody holding one file
// thinks it is every key.
const FULL_BACKUP_NOTE = {
  launch:
    "It is the dev wallet and the bundle wallets. The Transfer tab's source and destination wallets are NOT in this file — back them up from the Transfer tab.",
  transfer:
    "It is the source wallet and the destination wallets. The Launch tab's wallets are NOT in this file — back them up from the Launch tab.",
};

/** A request the caller got wrong: 400, never 500. */
function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/** Keystore and validation errors are the caller's to fix; anything that already has a status keeps it. */
function asBadRequest(err) {
  if (!err.status) err.status = 400;
  return err;
}

// keystore.add() refuses an unknown role too, but only after other checks, and the
// cap below must not be skippable by a typo, so the role is refused first.
function assertRole(role) {
  if (!WALLET_ROLES.has(role)) throw badRequest(`role must be one of ${[...WALLET_ROLES].join(', ')} (got "${role}")`);
}

module.exports = function walletRoutes(ctx) {
  const router = express.Router();
  const maxWallets = () => ctx.config.maxWallets;

  // At most maxWallets wallets per target role (bundle, dest) per user, counted
  // separately so one scope's wallets never use up the other's room. Refused
  // before the keystore is touched.
  const CAPPED = { bundle: 'bundle wallets', dest: 'destination wallets' };
  function assertRoom(ks, role, adding) {
    if (!CAPPED[role]) return;
    const have = ks.walletsWithRole(role).length;
    if (have + adding > maxWallets()) {
      throw badRequest(
        `at most ${maxWallets()} ${CAPPED[role]} per user (MAX_WALLETS). You have ${have}; ` +
          `${adding} more would be ${have + adding}. Remove some first, or add up to ${Math.max(0, maxWallets() - have)}.`
      );
    }
  }

  // GET /api/wallets: addresses, roles and HYPE balances. Never key material.
  // ?quote=0x... adds each wallet's balance of that quote and is IGNORED (not rejected)
  // unless it is on Montra's quote list; ?token=0x... adds the launched token's.
  // Amounts are decimal strings in wei / base units.
  router.get('/wallets', requireApiKey, async (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      let scope;
      try {
        scope = scopeOf(req.query && req.query.scope);
      } catch (e) {
        return next(e); // already status 400
      }
      // Only this scope's wallets: balances are read for them and nothing else.
      const all = ks.list().filter((w) => w.role === scope.source || w.role === scope.targets);
      const q = req.query || {};
      let quote = null;
      if (typeof q.quote === 'string' && isAddress(q.quote)) {
        const want = getAddress(q.quote);
        const quotes = await ctx.montra.quotes().catch(() => []);
        if (quotes.some((x) => getAddress(x.address) === want)) quote = want;
      }
      const token = typeof q.token === 'string' && isAddress(q.token) ? getAddress(q.token) : null;
      const erc20s = [...new Set([quote && quote !== NATIVE ? quote : null, token].filter(Boolean))];
      const bal = all.length ? await balancesOf(ctx.read, all.map((w) => w.address), { tokens: erc20s }) : {};
      const view = (w) => {
        const b = bal[w.address];
        const out = { id: w.id, address: w.address, label: w.label, role: w.role, hype: b.hype.toString() };
        if (quote) out.quote = (quote === NATIVE ? b.hype : b.tokens[quote]).toString();
        if (token) out.token = b.tokens[token].toString();
        return out;
      };
      // `dev` is the scope's source wallet (dev for launch, source for transfer);
      // the key keeps its name so the launch response is unchanged.
      res.json({
        dev: all.filter((w) => w.role === scope.source).map(view)[0] || null,
        wallets: all.filter((w) => w.role === scope.targets).map(view),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/wallets/generate', requireApiKey, (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const { count = 1, label, role = 'bundle' } = req.body || {};
      assertRole(role);
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1 || n > 100) throw badRequest('count must be 1-100');
      assertRoom(ks, role, n);
      const made = ks.generate(n, { label, role });
      activityFor(req.user.id).record('wallets', `generated ${made.length} ${role} wallet(s)`, {
        addresses: made.map((w) => w.address),
      });
      res.json(made);
    } catch (err) {
      next(asBadRequest(err));
    }
  });

  router.post('/wallets/import', requireApiKey, async (req, res, next) => {
    let keys;
    let role;
    let label;
    let ks;
    try {
      ks = keystoreFor(req.user.id);
      ({ label, role = 'bundle' } = req.body || {});
      const { privateKeys } = req.body || {};
      assertRole(role);
      keys = (Array.isArray(privateKeys) ? privateKeys : String(privateKeys || '').split(/[\s,]+/))
        .map((k) => String(k).trim())
        .filter(Boolean);
      if (!keys.length) throw badRequest('privateKeys is required');
      assertRoom(ks, role, keys.length);
    } catch (err) {
      return next(asBadRequest(err));
    }
    let addresses;
    try {
      addresses = keys.map((k) => new Wallet(k.startsWith('0x') ? k : `0x${k}`).address);
    } catch (_err) {
      return next(badRequest('privateKeys contains an invalid private key'));
    }
    try {
      // A wallet with code is refused: contracts cannot sign, and a 7702-delegated
      // EOA (code 0xef0100...) is a sender the node may refuse or misbehave for.
      const codes = await ctx.read.batch(addresses.map((a) => ({ method: 'eth_getCode', params: [a, 'latest'] })));
      codes.forEach((c, i) => {
        if (c.error) throw c.error;
        if (c.result !== '0x') {
          const delegated = String(c.result).toLowerCase().startsWith('0xef0100');
          throw badRequest(`${addresses[i]} has code on chain${delegated ? ' (a 7702-delegated account)' : ''}; only plain EOAs can be imported`);
        }
      });
    } catch (err) {
      return next(err);
    }
    try {
      const added = ks.importKeys(keys, { label, role });
      activityFor(req.user.id).record('wallets', `imported ${added.length} ${role} wallet(s)`, {
        addresses: added.map((w) => w.address),
      });
      return res.json(added);
    } catch (err) {
      return next(asBadRequest(err));
    }
  });

  // -- the archive is not on this API --------------------------------------
  // A delete moves the wallet into an archive encrypted exactly as the live
  // keystore is, rather than dropping the key (see keystore.remove). Reading that
  // archive, restoring from it and purging it are SERVER-SIDE ONLY: three
  // `npm run archive:*` commands in backend/scripts/archive.js, and there are
  // deliberately no routes here for them.
  //
  // The archive is the recovery path for a wallet compromise, so it must not be
  // reachable by the credential a compromise is most likely to yield. Whoever
  // holds the API key can already delete wallets; they must not also be able to
  // list what was deleted, put a revoked key back into the live keystore, or
  // destroy the copies that make the deletes survivable. That last one is the
  // point: an attacker who could purge could make a mistaken or malicious delete
  // permanent, and the archive would have bought nothing.
  //
  // Deleting a wallet is still an archive write, and stays on this API; it is
  // what the console's delete does.

  // DELETE /api/wallets/:id: remove from the live keystore. The key is not
  // destroyed: it moves to the archive, and the console's dialog says so.
  // `npm run archive:restore` on the server is the way back, and
  // `npm run archive:purge` is what destroys it.
  router.delete('/wallets/:id', requireApiKey, (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      // Funding and seed wallets are deleted from the Season tab, which first checks that no
      // campaign pays from the wallet or owes it a transfer (routes/season.js).
      const target = ks.list().find((w) => w.id === req.params.id);
      if (target && (target.role === 'funder' || target.role === 'seed')) throw badRequest('this is a Season tab wallet; delete it from the Season tab');
      const out = ks.remove(req.params.id);
      activityFor(req.user.id).record(
        'wallets',
        `archived wallet ${out.address} — recoverable from the server until purged`,
        { address: out.address }
      );
      // The archive is capped, so this delete may have destroyed an OLDER key to
      // make room: an irreversible loss nobody asked for, on a request that was
      // about a different wallet. One line per evicted address, because that line
      // is very likely the only remaining trace the key ever existed. Never fold
      // these into a count: an address is what an operator can act on.
      for (const gone of out.evicted || []) {
        activityFor(req.user.id).record(
          'wallets',
          `evicted wallet ${gone.address} from a full archive — its key is destroyed`,
          { address: gone.address, deletedAt: gone.deletedAt, reason: 'archive full' }
        );
      }
      res.json(out);
    } catch (err) {
      next(asBadRequest(err));
    }
  });

  // Deliberate key export: requires the API key AND an explicit confirm flag,
  // because this is the one route that puts a private key on the wire.
  router.post('/wallets/export', requireApiKey, requireAuthConfigured, (req, res, next) => {
    try {
      const ks = keystoreFor(req.user.id);
      const { id, confirm } = req.body || {};
      if (confirm !== true) throw badRequest('export requires { confirm: true }');
      console.warn(`[montra-launcher] PRIVATE KEY EXPORTED for wallet ${id}`);
      const out = ks.exportKey(id);
      // The fact, never the key.
      activityFor(req.user.id).record('export', `exported the private key for ${out.address}`, {
        address: out.address,
      });
      res.json(out);
    } catch (err) {
      next(asBadRequest(err));
    }
  });

  // POST /api/wallets/backup: one scope's private keys, for an offline backup:
  // the dev and bundle wallets (scope launch, the default) or the source and
  // dest wallets (scope transfer). Three shapes: (neither) every wallet of the
  // scope; { role } one tier of it ('dev' or 'bundle'; 'source' or 'dest');
  // { walletIds } exactly those rows, intersected with the scope's floor, so a
  // foreign id can only export fewer. Same two locks as /wallets/export.
  router.post('/wallets/backup', requireApiKey, requireAuthConfigured, (req, res, next) => {
    try {
      const body = req.body || {};
      if (body.confirm !== true) throw badRequest('backup requires { confirm: true }');
      const scope = scopeOf(body.scope);
      const own = new Set(rolesOf(scope));

      const ks = keystoreFor(req.user.id);
      // The floor this never exports past. Everything below only narrows it.
      const all = ks.exportAll().filter((w) => own.has(w.role));

      const role = typeof body.role === 'string' && body.role ? body.role : null;
      if (role && !own.has(role)) throw badRequest(`role must be one of ${[...own].join(', ')}`);
      const requestedIds = Array.isArray(body.walletIds) ? new Set(body.walletIds.map(String)) : null;

      const wallets = requestedIds
        ? all.filter((w) => requestedIds.has(w.id))
        : role
          ? all.filter((w) => w.role === role)
          : all;

      const what = requestedIds ? 'selected' : role || 'all';
      console.warn(`[montra-launcher] KEYSTORE BACKUP EXPORTED (${what}) — ${wallets.length} private keys`);
      // The count and the scope, never the keys, and never an address this file
      // did not carry. An audit trail that is itself a copy of the keystore would
      // be worse than no audit trail.
      activityFor(req.user.id).record(
        'export',
        `downloaded a backup of ${wallets.length} ${what} private key(s)`,
        { count: wallets.length, scope: what, walletScope: scope.name }
      );
      res.json({
        exportedAt: new Date().toISOString(),
        chainId: ctx.config.chainId,
        count: wallets.length,
        scope: what,
        walletScope: scope.name, // which wallets: launch (dev + bundle) or transfer (source + dest)
        // Said in the file itself, because a backup outlives the session that
        // produced it and the person opening it months later has no way to tell a
        // whole-tab file from a hand-picked one by looking at the keys — nor which
        // tab's wallets it holds (a complete set is one file per tab).
        note:
          what === 'selected'
            ? `Selected export — ${wallets.length} of ${all.length} wallet(s), the rows ticked in the console. The rest are NOT in this file.`
            : role
              ? `Per-tier export — the ${wallets.length} ${role} wallet(s) only. Other wallets are NOT in this file.`
              : FULL_BACKUP_NOTE[scope.name],
        warning:
          'These private keys control real funds. Anyone holding this file can spend every wallet in it. ' +
          'Store it offline. There are no mnemonics: the keystore holds private keys only. ' +
          `It holds this account's ${rolesOf(scope)[0]} and ${rolesOf(scope)[1]} wallets only.`,
        wallets,
      });
    } catch (err) {
      next(asBadRequest(err));
    }
  });

  // GET /api/activity: this user's own record of funding, sweeps, sells,
  // launches, wallets and exports.
  //
  // ?user=<id> is the admin exception, and it is honoured ONLY for a caller named
  // in ADMIN_USERS. For anyone else the parameter is ignored outright: they get
  // their own log, exactly as if they had not passed it. That is not laziness:
  // an error would tell a caller holding a stolen key that admins exist here and
  // let them enumerate who. See the header of store/activity.js.
  router.get('/activity', requireApiKey, (req, res, next) => {
    try {
      const { limit = 100, kind = null, user = null } = req.query;
      res.json(viewFor(req.user.id, { user, limit: Number(limit), kind }).entries);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/users: who exists, so an admin's console can offer a selector.
  // Admin only, and ids and names only: no keys, no hashes, no counts of what
  // anyone holds.
  router.get('/users', (req, res) => {
    if (!users.isAdmin(req.user.id)) return res.status(403).json({ error: 'not permitted' });
    return res.json(users.list().map((u) => ({ id: u.id, name: u.name })));
  });

  return router;
};
