'use strict';
const { createApp } = require('../../server');

// Starts the app on an ephemeral port and passes the base URL to fn.
async function withServer(ctx, fn) {
  const app = createApp(ctx);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

module.exports = { withServer };
