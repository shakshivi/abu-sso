'use strict';
const { jwtVerify, createRemoteJWKSet } = require('jose');

/**
 * Token validation and role checks shared by all services.
 * Tokens are verified locally against the identity provider's public keys (TRD section 4).
 *
 * @param {object} opts
 * @param {string} opts.issuer  Expected token issuer, e.g. http://localhost:8080/realms/abu-sso
 * @param {Function} [opts.jwks] Key resolver. Defaults to the issuer's remote JWKS (tests inject their own).
 */
function createAuth({ issuer, jwks }) {
  if (!issuer) throw new Error('issuer is required');
  const keys =
    jwks || createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));

  async function authenticate(req, res, next) {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({ error: 'missing_token' });
    }
    try {
      const { payload } = await jwtVerify(token, keys, { issuer });
      req.user = {
        id: payload.sub,
        username: payload.preferred_username,
        name: payload.name,
        roles: (payload.realm_access && payload.realm_access.roles) || [],
      };
      return next();
    } catch (err) {
      // Fail securely: any verification problem is a 401, with no detail leaked.
      return res.status(401).json({ error: 'invalid_token' });
    }
  }

  function requireRole(...allowed) {
    return (req, res, next) => {
      if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
      if (!req.user.roles.some((r) => allowed.includes(r))) {
        return res.status(403).json({ error: 'forbidden' });
      }
      return next();
    };
  }

  return { authenticate, requireRole };
}

module.exports = { createAuth };
