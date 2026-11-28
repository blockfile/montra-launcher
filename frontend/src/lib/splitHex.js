// Splits a string into plain and hex segments so a sentence can stay in the UI face
// while any address or hash inside it is set in the data face. Pure; no React.
const HEX = /0x[0-9a-fA-F]{8,}/g;

export function splitHex(str) {
  const s = String(str ?? '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(HEX)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), hex: false });
    out.push({ text: m[0], hex: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), hex: false });
  return out;
}
