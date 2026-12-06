'use strict';
const { AppError } = require('./errors');

// Amounts are handled as decimal strings and added or subtracted inside the database,
// so there is no floating-point rounding anywhere in the money path.
const MAX_AMOUNT_CENTS = 50000000n; // 500,000.00 per transaction
const WHOLE_RE = /^\d{1,9}$/;
const FRACTION_RE = /^\d{1,2}$/;
const KEY_RE = /^[A-Za-z0-9_-]+$/; // length is checked separately (8 to 64)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseAmount(input) {
  const bad = () => new AppError(400, 'invalid_amount');
  if (typeof input !== 'string' && typeof input !== 'number') throw bad();
  if (typeof input === 'number' && !Number.isFinite(input)) throw bad();
  const text = String(input).trim();
  const parts = text.split('.');
  if (parts.length > 2) throw bad();
  const [whole, frac = ''] = parts;
  if (!WHOLE_RE.test(whole) || (parts.length === 2 && !FRACTION_RE.test(frac))) throw bad();
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  if (cents <= 0n || cents > MAX_AMOUNT_CENTS) throw bad();
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

function validateIdempotencyKey(key) {
  if (typeof key !== 'string' || key.length < 8 || key.length > 64 || !KEY_RE.test(key)) throw new AppError(400, 'invalid_idempotency_key');
  return key;
}

function validateUuid(value, code) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new AppError(400, code);
  return value;
}

module.exports = { parseAmount, validateIdempotencyKey, validateUuid };
