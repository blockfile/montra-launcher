'use strict';
const config = require('../config');
const users = require('../users/users');

// GET /api/health: public, so it is registered directly on the app BEFORE identify
// (server.js), and answers who the caller is without ever refusing them.
module.exports = function healthHandler(ctx) {
  return async function health(req, res, next) {
    try {
      const user = users.enabled() ? users.findByKey(req.get('x-api-key') || req.query.key) : null;
      // The id the /api routes would resolve this same request to; the admin bit
      // must come from the same id, or the console offers a control the backend ignores.
      const callerId = users.enabled() ? user?.id : 'default';
      const [addresses, rpc] = await Promise.all([
        ctx.montra.addresses().catch((e) => ({ error: e.message })),
        ctx.rpcHealth(),
      ]);
      res.json({
        name: 'montra-launcher',
        dryRun: ctx.config.dryRun,
        chainId: ctx.config.chainId,
        registry: ctx.config.montraRegistry,
        explorer: ctx.config.explorerUrl || '',
        maxWallets: ctx.config.maxWallets,
        defaultSlippageBps: ctx.config.defaultSlippageBps,
        apiKeyRequired: users.enabled() || Boolean(config.apiKey),
        multiUser: users.enabled(),
        user: user ? user.name : null,
        // Granted only by ADMIN_USERS in the environment, never by anything the API can write.
        admin: users.isAdmin(callerId),
        addresses,
        rpc,
      });
    } catch (err) { next(err); }
  };
};
