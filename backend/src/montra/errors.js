'use strict';
const { ALL_ERRORS } = require('./abi');

// Montra RPC refusals (docs 2220-2239) → what the sender does next.
// 'all-low-minute' is a scope of 'limit', not a code of its own (facts §5).
const WAIT = new Set(['limit', 'busy', 'nodes', 'in-flight', 'budget', 'paused']);
const PERMANENT = new Set(['scope', 'invalid', 'contract-sender', 'guard', 'gas-limit', 'gas-low']);

const MESSAGES = {
  TooLittleReceived: 'The price moved past your minimum output; re-quote and try again.',
  Expired: 'The trade deadline passed before it could run; re-sign it.',
  PoolNotInitialized: 'The pool is not visible on chain yet; wait for the launch to land.',
  IncorrectValue: 'The HYPE sent does not match the amount; this is a console bug.',
  FailedDeployment: 'This launch (same salt) already exists; it was sent before.',
  InvalidFeeRecipient: 'A fee recipient is not allowed (zero address or a system contract).',
  InvalidRecipients: 'The fee split is not valid (zero address, duplicate, or shares not summing to 10,000).',
  LaunchesPaused: 'Montra has paused launches.',
  QuoteNotEnabled: 'That quote asset is not enabled on Montra.',
  FirstBuySlippage: 'The first buy would get less than its minimum.',
  ERC20InsufficientAllowance: 'The token allowance is too low; approve first.',
  ERC20InsufficientBalance: 'The wallet does not hold enough of that token.',
};

function toBigIntish(v) {
  if (v === undefined || v === null || v === '') return undefined;
  return BigInt(v);
}

function hexFrom(data) {
  if (typeof data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data)) return data;
  if (data && typeof data === 'object') {
    for (const k of ['data', 'revert', 'error']) if (typeof data[k] === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data[k])) return data[k];
  }
  return null;
}

function decodeRevert(data) {
  const hex = hexFrom(data);
  if (!hex) return null;
  try {
    const parsed = ALL_ERRORS.parseError(hex);
    if (!parsed) return null;
    return { name: parsed.name, args: parsed.args, selector: parsed.selector, message: MESSAGES[parsed.name] || `Reverted: ${parsed.name}` };
  } catch {
    return null;
  }
}

function explainRefusal(err) {
  const data = err && err.data;
  const d = data && typeof data === 'object' ? data : {};
  const code = d.montra;
  if (err && err.code === 429) return { action: 'wait', code: 'http-429', retryAfterSec: Number(d.retryAfter) || 2, message: 'The RPC is rate-limiting this server.' };
  if (WAIT.has(code)) return { action: 'wait', code, retryAfterSec: Number(d.retryAfter) || 5, message: `Montra RPC is holding sends (${code}).` };
  switch (code) {
    case 'nonce-low':
    case 'nonce-high':
      return { action: 'use-next', code, next: Number(toBigIntish(d.next)), message: `Nonce out of line (${code}).` };
    case 'nonce-pending':
      return { action: 'never-resend', code, message: 'A transaction at this nonce is already pending; it must not be resent.' };
    case 'nonce-blocked':
      return { action: 'resign-next', code, next: Number(toBigIntish(d.next)), message: 'An earlier send was dropped; re-signing at the next nonce.' };
    case 'not-posted':
      return { action: 'reconcile', code, message: 'Montra could not confirm posting; checking whether it landed before resending.' };
    case 'fee-low':
      return { action: 'raise-fee', code, need: toBigIntish(d.need), message: 'Fee cap too low; raising it.' };
    case 'funds':
      return { action: 'funds', code, message: 'The wallet cannot pay for this transaction; top it up.' };
    case 'barred':
      return { action: 'barred', code, message: 'Montra barred this account for an hour after repeated drops.' };
    case 'gas-limit':
    case 'gas-low':
      return { action: 'permanent', code, message: `Montra refused the gas limit (${code}); fix the gas limit for this transaction.` };
    default:
      if (PERMANENT.has(code)) return { action: 'permanent', code, message: `Montra refused this transaction permanently (${code}).` };
  }
  const revert = decodeRevert(data);
  if (revert) return { action: 'revert', code: code || 'revert', revert, message: revert.message };
  return { action: 'unknown', code, message: (err && err.message) || 'Unknown RPC error' };
}

module.exports = { explainRefusal, decodeRevert, MESSAGES };
