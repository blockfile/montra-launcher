'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMetadataClient, MetadataError } = require('./metadata');
const { fakeFetch } = require('../../test/helpers/fakeFetch');

const BASE = 'https://api.montramarkets.xyz';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const IMG = 'ipfs://bafyimg';

test('uploads raw image bytes with their content type', async () => {
  const f = fakeFetch([(url, init) => (url === `${BASE}/api/metadata/image` ? { json: { id: 'abc', url: 'https://x/abc', uri: 'ipfs://bafyimg' } } : undefined)]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  const out = await m.uploadImage(PNG, 'image/png');
  assert.equal(out.uri, 'ipfs://bafyimg');
  assert.equal(out.url, 'https://x/abc');
  assert.equal(f.seen[0].init.method, 'POST');
  assert.equal(f.seen[0].init.headers['content-type'], 'image/png');
  assert.deepEqual(f.seen[0].init.body, PNG);
});

test('image 2xx with url only is refused: the on-chain logo needs an ipfs:// uri', async () => {
  const f = fakeFetch([() => ({ json: { id: 'abc', url: 'https://x/abc' } })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadImage(PNG, 'image/png'), (e) => e instanceof MetadataError && e.status === 200 && /ipfs:\/\//.test(e.message));
});

test('image 2xx with an empty object is refused', async () => {
  const f = fakeFetch([() => ({ json: {} })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadImage(PNG, 'image/png'), (e) => e instanceof MetadataError);
});

test('uploads the document as flat JSON and returns its uri', async () => {
  const f = fakeFetch([(url, init) => (url === `${BASE}/api/metadata` ? { json: { uri: 'ipfs://bafydoc' } } : undefined)]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  const out = await m.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG, website: 'https://t.xyz' });
  assert.equal(out.uri, 'ipfs://bafydoc');
  assert.equal(f.seen[0].init.headers['content-type'], 'application/json');
  const body = JSON.parse(f.seen[0].init.body);
  assert.equal(body.image, IMG);
  assert.equal(body.website, 'https://t.xyz');
  assert.equal(body.links, undefined);
});

test('document body keeps the section 6 key order and omits empty links', async () => {
  const f = fakeFetch([() => ({ json: { uri: 'ipfs://bafydoc' } })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await m.uploadDocument({ name: 'T', symbol: 'T', description: 'd', image: IMG, twitter: 'https://x.com/t', telegram: '', website: 'https://t.xyz' });
  assert.equal(f.seen[0].init.body, `{"name":"T","symbol":"T","description":"d","image":"${IMG}","website":"https://t.xyz","twitter":"https://x.com/t"}`);
});

test('document 2xx with an empty object is refused', async () => {
  const f = fakeFetch([() => ({ json: {} })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG }), (e) => e instanceof MetadataError && e.status === 200);
});

test('document 2xx with a non-ipfs uri is refused', async () => {
  const f = fakeFetch([() => ({ json: { uri: 'https://x' } })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG }), (e) => e instanceof MetadataError && /ipfs:\/\//.test(e.message));
});

test('a 2xx non-JSON body becomes MetadataError on each endpoint, not a TypeError', async () => {
  const fi = fakeFetch([() => ({ status: 200, text: '<html>sinkhole</html>' })]);
  const mi = createMetadataClient({ baseUrl: BASE, fetchImpl: fi });
  await assert.rejects(mi.uploadImage(PNG, 'image/png'), (e) => e instanceof MetadataError && e.status === 200);
  const fd = fakeFetch([() => ({ status: 200, text: '<html>sinkhole</html>' })]);
  const md = createMetadataClient({ baseUrl: BASE, fetchImpl: fd });
  await assert.rejects(md.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG }), (e) => e instanceof MetadataError && e.status === 200);
});

test('document fields over their section 6 caps are refused before any network call', async () => {
  const f = fakeFetch([]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadDocument({ name: 'N'.repeat(49), symbol: 'T', description: '', image: IMG }), /name/);
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'S'.repeat(17), description: '', image: IMG }), /symbol/);
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'T', description: 'é'.repeat(601), image: IMG }), /description/);
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG, website: 'https://x/' + 'a'.repeat(250) }), /website/);
  assert.equal(f.seen.length, 0);
});

test('uploadDocument with image https:// throws before any fetch', async () => {
  const f = fakeFetch([]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'T', description: '', image: 'https://x' }), (e) => e instanceof MetadataError && /ipfs:\/\//.test(e.message));
  assert.equal(f.seen.length, 0);
});

test('uploadDocument with no image throws before any fetch', async () => {
  const f = fakeFetch([]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadDocument({ name: 'T', symbol: 'T', description: '' }), (e) => e instanceof MetadataError);
  assert.equal(f.seen.length, 0);
});

test('a 429 or 4xx becomes MetadataError with the status', async () => {
  const f = fakeFetch([() => ({ status: 429, json: { error: 'too many' } })]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadImage(PNG, 'image/png'), (e) => e instanceof MetadataError && e.status === 429 && e.message.includes('too many'));
});

test('error message follows section 6.3: message, then error with first issue, then status', async () => {
  const m1 = createMetadataClient({ baseUrl: BASE, fetchImpl: fakeFetch([() => ({ status: 400, json: { message: 'bad name' } })]) });
  await assert.rejects(m1.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG }), (e) => e.status === 400 && e.message.includes('bad name'));
  const m2 = createMetadataClient({ baseUrl: BASE, fetchImpl: fakeFetch([() => ({ status: 400, json: { error: 'Invalid', issues: [{ path: ['name'], message: 'too long' }] } })]) });
  await assert.rejects(m2.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG }), (e) => e.message.includes('Invalid: name: too long'));
  const m3 = createMetadataClient({ baseUrl: BASE, fetchImpl: fakeFetch([() => ({ status: 500, json: {} })]) });
  await assert.rejects(m3.uploadDocument({ name: 'T', symbol: 'T', description: '', image: IMG }), (e) => e.status === 500 && e.message.includes('the API answered 500'));
});

test('refuses images over 2 MB and unknown types before any network call', async () => {
  const f = fakeFetch([]);
  const m = createMetadataClient({ baseUrl: BASE, fetchImpl: f });
  await assert.rejects(m.uploadImage(Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png'), /2 MB/);
  await assert.rejects(m.uploadImage(PNG, 'image/svg+xml'), /PNG, JPEG, WebP or GIF/);
  assert.equal(f.seen.length, 0);
});
