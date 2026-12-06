'use strict';
const { createRpc } = require('./rpc/client');
const { guardSends } = require('./send/dryrun');
const { createScheduler } = require('./send/scheduler');
const { createReceipts } = require('./send/receipts');
const { createNonces } = require('./send/nonces');
const { createSender } = require('./send/sender');
const { createJobStore } = require('./jobs/store');
const { createRunner } = require('./jobs/runner');
const { createMetadataClient } = require('./montra/metadata');
const { createMontra } = require('./montra');

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createContext({ config, fetchImpl = globalThis.fetch, now = Date.now, sleep = defaultSleep }) {
  const read = createRpc({ url: config.readRpcUrl, fetchImpl, sleep, allowSend: false });
  const sendRpc = guardSends(createRpc({ url: config.sendRpcUrl, fetchImpl, sleep }), { dryRun: config.dryRun });
  const scheduler = createScheduler({ perMin: config.sendPerMin, gapMs: config.sendGapMs, approvalsPerMin: config.approvalsPerMin, transfersPerMin: config.transfersPerMin, now, sleep });
  const receipts = createReceipts({ rpc: read, intervalMs: config.receiptPollMs, timeoutMs: config.receiptTimeoutMs, sleep, now });
  const nonces = createNonces({ rpc: sendRpc });
  const sender = createSender({ rpc: sendRpc, feeRpc: read, scheduler, receipts, nonces, chainId: config.chainId, dryRun: config.dryRun, sleep });
  const jobs = createJobStore({ dir: config.jobsDir, now });
  const runner = createRunner({ store: jobs, now });
  const metadata = createMetadataClient({ baseUrl: config.montraApiUrl, fetchImpl });
  const montra = createMontra({ rpc: read, registry: config.montraRegistry, now });

  // GET <sendRpcUrl>/health, reduced to what the console shows (implementation-facts §5.4).
  // sends.enabled / sends.reason are the gate fields; route is undocumented and may be absent.
  async function rpcHealth() {
    try {
      const res = await fetchImpl(`${config.sendRpcUrl.replace(/\/+$/, '')}/health`);
      const body = await res.json();
      const sends = body && body.sends ? body.sends : null;
      return {
        ok: Boolean(res.ok && body && body.ok !== false),
        sends: sends ? { enabled: sends.enabled === true, reason: sends.reason ?? null, retryAfter: sends.retryAfter ?? null } : null,
        route: (sends && sends.route) || null,
        reason: (sends && sends.reason) || null,
      };
    } catch (err) {
      return { ok: false, sends: null, route: null, reason: err.message };
    }
  }

  const ctx = { config, read, sendRpc, scheduler, receipts, nonces, sender, jobs, runner, metadata, montra, rpcHealth, now, sleep, fetchImpl };
  // The Season tab: its per-user stores and the campaign runner (season/runner.js).
  require('./season').attach(ctx);
  return ctx;
}

module.exports = { createContext };
