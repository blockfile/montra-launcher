'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRpc, RpcError, SEND_METHODS } = require('./client');
const { fakeFetch } = require('../../test/helpers/fakeFetch');
const { fakeClock } = require('../../test/helpers/clock');

const rpcOk = (result) => (url, init) => {
  const body = JSON.parse(init.body);
  return { json: Array.isArray(body) ? body.map((b) => ({ jsonrpc: '2.0', id: b.id, result })) : { jsonrpc: '2.0', id: body.id, result } };
};

test('call posts JSON-RPC and returns the result', async () => {
  const f = fakeFetch([rpcOk('0x1')]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f });
  assert.equal(await rpc.call('eth_chainId'), '0x1');
  const body = JSON.parse(f.seen[0].init.body);
  assert.equal(body.method, 'eth_chainId');
  assert.equal(f.seen[0].init.method, 'POST');
});

test('a JSON-RPC error becomes RpcError with code and data', async () => {
  const f = fakeFetch([() => ({ json: { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'limited', data: { montra: 'busy', retryAfter: 3 } } } })]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, maxReadRetries: 0 });
  await assert.rejects(rpc.call('eth_getBalance', ['0x0', 'latest']), (e) => e instanceof RpcError && e.code === -32005 && e.data.montra === 'busy');
});

test('reads retry on 429 and on a Montra rate-limit refusal, waiting retryAfter', async () => {
  const clock = fakeClock();
  let n = 0;
  const f = fakeFetch([(url, init) => {
    n += 1;
    if (n === 1) return { status: 429, headers: { 'retry-after': '2' }, json: {} };
    if (n === 2) return { json: { jsonrpc: '2.0', id: 2, error: { code: -32005, message: 'x', data: { montra: 'limit', retryAfter: 4 } } } };
    return rpcOk('0xabc')(url, init);
  }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, sleep: clock.sleep });
  const t0 = clock.now();
  assert.equal(await rpc.call('eth_blockNumber'), '0xabc');
  assert.equal(n, 3);
  assert.ok(clock.now() - t0 >= 6000);
});

test('eth_sendRawTransaction is never retried by the client', async () => {
  let n = 0;
  const f = fakeFetch([() => { n += 1; return { status: 429, json: {} }; }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, sleep: async () => {} });
  await assert.rejects(rpc.call('eth_sendRawTransaction', ['0x00']));
  assert.equal(n, 1);
});

test('a read-only client refuses send and sign methods before any network call', async () => {
  const f = fakeFetch([rpcOk('0x')]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, allowSend: false });
  for (const m of SEND_METHODS) await assert.rejects(rpc.call(m, []), /read-only/);
  assert.equal(f.seen.length, 0);
});

test('batch returns per-request results and errors in order', async () => {
  const f = fakeFetch([(url, init) => {
    const body = JSON.parse(init.body);
    return { json: body.map((b, i) => (i === 1 ? { jsonrpc: '2.0', id: b.id, error: { code: -1, message: 'no' } } : { jsonrpc: '2.0', id: b.id, result: `r${i}` })) };
  }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f });
  const out = await rpc.batch([{ method: 'a', params: [] }, { method: 'b', params: [] }, { method: 'c', params: [] }]);
  assert.equal(out[0].result, 'r0');
  assert.ok(out[1].error instanceof RpcError);
  assert.equal(out[2].result, 'r2');
});

test('a batch containing a send is never retried by the client', async () => {
  let n = 0;
  const f = fakeFetch([() => { n += 1; return { status: 429, json: {} }; }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, sleep: async () => {} });
  await assert.rejects(rpc.batch([{ method: 'eth_chainId', params: [] }, { method: 'eth_sendRawTransaction', params: ['0x00'] }]));
  assert.equal(n, 1);
});

test('a whole-batch rate-limit error object is retried, not read as missing responses', async () => {
  const clock = fakeClock();
  let n = 0;
  const f = fakeFetch([(url, init) => {
    n += 1;
    if (n === 1) return { json: { jsonrpc: '2.0', id: null, error: { code: -32005, message: 'limited', data: { montra: 'limit', retryAfter: 2 } } } };
    const body = JSON.parse(init.body);
    return { json: body.map((b, i) => ({ jsonrpc: '2.0', id: b.id, result: `r${i}` })) };
  }]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f, sleep: clock.sleep });
  const t0 = clock.now();
  const out = await rpc.batch([{ method: 'a', params: [] }, { method: 'b', params: [] }]);
  assert.equal(n, 2);
  assert.ok(clock.now() - t0 >= 2000);
  assert.equal(out[0].result, 'r0');
  assert.equal(out[1].result, 'r1');
});

test('a whole-batch non-rate-limit error object rejects with its own code and data', async () => {
  const f = fakeFetch([() => ({ json: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request', data: { why: 'shape' } } } })]);
  const rpc = createRpc({ url: 'https://x.invalid', fetchImpl: f });
  await assert.rejects(rpc.batch([{ method: 'a', params: [] }]), (e) => e instanceof RpcError && e.code === -32600 && e.data.why === 'shape');
});
