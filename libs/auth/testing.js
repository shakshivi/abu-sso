'use strict';
const { generateKeyPair, SignJWT } = require('jose');
const { createAuth } = require('./index');

const ISSUER = 'http://localhost:8080/realms/abu-sso';

/** Builds an auth instance backed by a throwaway key pair, plus a token signer, for tests. */
async function makeTestAuth() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const auth = createAuth({ issuer: ISSUER, jwks: async () => publicKey });

  async function signToken({ roles = [], issuer = ISSUER, expiresIn = '5m', key = privateKey, sub = 'user-123', name } = {}) {
    return new SignJWT({ preferred_username: 'tester', name, realm_access: { roles } })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(sub)
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime(expiresIn)
      .sign(key);
  }

  return { auth, signToken, ISSUER, generateKeyPair };
}

module.exports = { makeTestAuth, ISSUER };
