'use strict';
const crypto = require('crypto');

// Token format: abu1.<base64url JSON payload>.<base64url Ed25519 signature>
// The private key stays with the access service; gates need only the public key.
const PREFIX = 'abu1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class QrError extends Error {
  constructor(code, payload) {
    super(code);
    this.code = code;
    this.payload = payload; // only set when the signature was valid (e.g. an expired token)
  }
}

function signToken(payload, privateKey) {
  const body = `${PREFIX}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  const signature = crypto.sign(null, Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${signature}`;
}

function verifyToken(token, publicKey, nowMs) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) throw new QrError('invalid_token');
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) throw new QrError('invalid_token');

  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) throw new QrError('invalid_token');

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new QrError('invalid_token');
  }
  const wellFormed =
    payload && payload.v === 1 && typeof payload.exp === 'number' && typeof payload.cid === 'string' && UUID_RE.test(payload.cid) && typeof payload.jti === 'string' && UUID_RE.test(payload.jti);
  if (!wellFormed) throw new QrError('invalid_token');

  if (nowMs >= payload.exp * 1000) throw new QrError('expired', payload);
  return payload;
}

/** Loads the signing keys from the environment, or makes a temporary pair for development. */
function loadKeys(env = process.env) {
  if (env.QR_PRIVATE_KEY_PEM && env.QR_PUBLIC_KEY_PEM) {
    return {
      privateKey: crypto.createPrivateKey(env.QR_PRIVATE_KEY_PEM.replace(/\\n/g, '\n')),
      publicKey: crypto.createPublicKey(env.QR_PUBLIC_KEY_PEM.replace(/\\n/g, '\n')),
    };
  }
  console.warn('QR_PRIVATE_KEY_PEM / QR_PUBLIC_KEY_PEM not set: using a temporary key pair (tokens stop working when the service restarts)');
  return crypto.generateKeyPairSync('ed25519');
}

module.exports = { signToken, verifyToken, loadKeys, QrError };
