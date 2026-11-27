'use strict';

// Montra's public, keyless metadata API (docs 792-824; implementation-facts.md section 6).
// The URIs it returns are content hashes, so identical input always yields the identical URI.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGE = 2 * 1024 * 1024;

// Section 6.2 field caps: characters, and bytes where the site also limits bytes.
const CAPS = {
  name: { chars: 48 },
  symbol: { chars: 16 },
  description: { chars: 600, bytes: 1200 },
  website: { chars: 256, bytes: 512 },
  twitter: { chars: 256, bytes: 512 },
  telegram: { chars: 256, bytes: 512 },
  discord: { chars: 256, bytes: 512 },
};
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;
const LINK_KEYS = ['website', 'twitter', 'telegram', 'discord'];

class MetadataError extends Error {
  constructor(message, { status, body } = {}) { super(message); this.name = 'MetadataError'; this.status = status; this.body = body; }
}

// Section 6.3: message, else error (plus the first issue), else the status.
function describeFailure(status, body) {
  if (body && typeof body.message === 'string') return body.message;
  if (body && body.error != null) {
    const issue = Array.isArray(body.issues) ? body.issues[0] : undefined;
    return issue ? `${body.error}: ${issue.path.join('.')}: ${issue.message}` : String(body.error);
  }
  return `the API answered ${status}`;
}

function checkCap(field, value) {
  const cap = CAPS[field];
  if ([...value].length > cap.chars) throw new MetadataError(`${field} must be ${cap.chars} characters or fewer.`);
  if (cap.bytes && Buffer.byteLength(value, 'utf8') > cap.bytes) throw new MetadataError(`${field} must be ${cap.bytes} bytes or fewer.`);
}

function createMetadataClient({ baseUrl, fetchImpl = globalThis.fetch }) {
  async function post(path, init) {
    const res = await fetchImpl(`${baseUrl}${path}`, { method: 'POST', ...init });
    let body;
    try { body = await res.json(); } catch { body = undefined; }
    if (!res.ok) throw new MetadataError(`Montra metadata ${path}: ${describeFailure(res.status, body)}`, { status: res.status, body });
    return body;
  }

  async function uploadImage(bytes, contentType) {
    if (!IMAGE_TYPES.has(contentType)) throw new MetadataError('The logo must be PNG, JPEG, WebP or GIF.');
    if (bytes.length > MAX_IMAGE) throw new MetadataError('The logo must be 2 MB or smaller.');
    const body = await post('/api/metadata/image', { headers: { 'content-type': contentType }, body: bytes });
    return { id: body.id, url: body.url, uri: body.uri ?? body.url };
  }

  async function uploadDocument({ name, symbol, description, image, website, twitter, telegram, discord }) {
    const doc = {
      name: String(name ?? '').replace(BIDI_CONTROLS, '').trim(),
      symbol: String(symbol ?? '').replace(BIDI_CONTROLS, '').trim(),
      description: String(description ?? '').replace(BIDI_CONTROLS, '').trim(),
    };
    const links = { website, twitter, telegram, discord };
    for (const key of LINK_KEYS) links[key] = String(links[key] ?? '').trim();
    for (const [field, value] of Object.entries({ ...doc, ...links })) if (value) checkCap(field, value);

    const payload = { ...doc };
    if (image) payload.image = image;
    for (const key of LINK_KEYS) if (links[key]) payload[key] = links[key];

    const body = await post('/api/metadata', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { uri: body.uri };
  }

  return { uploadImage, uploadDocument };
}

module.exports = { createMetadataClient, MetadataError };
