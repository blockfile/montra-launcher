'use strict';
// No imports: this file also runs in the browser.

const HOLDERS = '0x0000000000000000000000000000000000000001';
const DEAD = '0x000000000000000000000000000000000000dEaD';
const ZERO = '0x0000000000000000000000000000000000000000';
const isAddress = (t) => /^0x[0-9a-fA-F]{40}$/.test(String(t));
const norm = (a) => String(a).toLowerCase();

function routeFor(choice) {
  switch (choice.kind) {
    case 'dev': return { recipients: [], shares: [] };
    case 'address': return { recipients: [choice.address], shares: [10000] };
    case 'holders': return { recipients: [HOLDERS], shares: [10000] };
    case 'split': return {
      recipients: choice.slots.map((s) => (s.address === 'HOLDERS' ? HOLDERS : s.address)),
      shares: choice.slots.map((s) => Number(s.share)),
    };
    default: throw new Error(`unknown fee route "${choice.kind}"`);
  }
}

function validateFeeRoute({ recipients, shares }) {
  const errors = [];
  if (recipients.length === 0 && shares.length === 0) return errors; // the dev wallet
  if (recipients.length !== shares.length) errors.push('Each fee recipient needs one share.');
  if (recipients.length > 4) errors.push('A fee split has at most 4 recipients.');
  const seen = new Set();
  for (const r of recipients) {
    if (!isAddress(r)) { errors.push(`"${r}" is not an address.`); continue; }
    if (norm(r) === norm(ZERO)) errors.push('The zero address cannot receive fees.');
    if (norm(r) === norm(DEAD)) errors.push('0x…dEaD cannot receive fees: they would be lost.');
    if (seen.has(norm(r))) errors.push(`${r} appears twice.`);
    seen.add(norm(r));
  }
  if (shares.some((s) => !Number.isInteger(s) || s <= 0)) errors.push('Every share must be a whole number above 0.');
  if (shares.reduce((a, b) => a + b, 0) !== 10000) errors.push('Shares must add up to 10,000 (100%).');
  return errors;
}

function locksFee({ recipients }) {
  return recipients.length > 1 || (recipients.length === 1 && norm(recipients[0]) === norm(HOLDERS));
}

module.exports = { HOLDERS, DEAD, ZERO, routeFor, validateFeeRoute, locksFee };
