'use strict';
const crypto = require('crypto');
const { jwtVerify, createRemoteJWKSet } = require('jose');

const b64url = (buf) => buf.toString('base64url');

/**
 * Browser login using the OpenID Connect authorization code flow with PKCE (UC-01).
 * Tokens are verified locally against the identity provider's public keys and are never stored in the session.
 */
function toTokenSet(t) {
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + (Number(t.expires_in) || 300) * 1000 };
}

function createOidcClient({ issuer, clientId, redirectUri, postLogoutRedirectUri, jwks, fetchImpl = fetch }) {
  if (!issuer || !clientId || !redirectUri) throw new Error('issuer, clientId and redirectUri are required');
  const base = `${issuer}/protocol/openid-connect`;
  const keys = jwks || createRemoteJWKSet(new URL(`${base}/certs`));

  function buildLoginRedirect(session) {
    const state = b64url(crypto.randomBytes(16));
    const nonce = b64url(crypto.randomBytes(16));
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    session.oidc = { state, nonce, verifier };
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      scope: 'openid profile email',
      redirect_uri: redirectUri,
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    return `${base}/auth?${params}`;
  }

  async function handleCallback(session, query) {
    const saved = session.oidc;
    delete session.oidc; // each login attempt can be completed only once
    if (!saved) throw new Error('no_login_in_progress');
    if (query.error) throw new Error('idp_error');
    const given = Buffer.from(String(query.state || ''));
    const expected = Buffer.from(saved.state);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      throw new Error('state_mismatch');
    }
    if (!query.code) throw new Error('missing_code');

    const res = await fetchImpl(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(query.code),
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: saved.verifier,
      }),
    });
    if (!res.ok) throw new Error('token_exchange_failed');
    const tokens = await res.json();

    const { payload: idToken } = await jwtVerify(tokens.id_token, keys, { issuer, audience: clientId });
    if (idToken.nonce !== saved.nonce) throw new Error('nonce_mismatch');
    const { payload: accessToken } = await jwtVerify(tokens.access_token, keys, { issuer });

    return {
      id: idToken.sub,
      username: idToken.preferred_username,
      name: idToken.name,
      roles: (accessToken.realm_access && accessToken.realm_access.roles) || [],
      // Kept only so logout can tell the IdP which session to end (id_token_hint).
      idToken: tokens.id_token,
      // For a server-side session that calls APIs on the user's behalf. Never sent to the browser.
      tokens: toTokenSet(tokens),
    };
  }

  /** Gets a new access token without asking the user to sign in again. */
  async function refresh(refreshToken) {
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) throw new Error('refresh_failed');
    let tokens;
    try {
      const res = await fetchImpl(`${base}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
      });
      if (!res.ok) throw new Error('refused');
      tokens = await res.json();
    } catch {
      throw new Error('refresh_failed');
    }
    if (!tokens || typeof tokens.access_token !== 'string') throw new Error('refresh_failed');
    return toTokenSet({ ...tokens, refresh_token: tokens.refresh_token || refreshToken });
  }

  function buildLogoutUrl(idTokenHint) {
    const params = new URLSearchParams({ client_id: clientId });
    // With a hint the IdP ends the session straight away instead of asking the user to confirm.
    if (idTokenHint) params.set('id_token_hint', idTokenHint);
    if (postLogoutRedirectUri) params.set('post_logout_redirect_uri', postLogoutRedirectUri);
    return `${base}/logout?${params}`;
  }

  return { buildLoginRedirect, handleCallback, refresh, buildLogoutUrl };
}

module.exports = { createOidcClient };
