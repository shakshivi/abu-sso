'use strict';
const crypto = require('crypto');
const { generateKeyPair, SignJWT } = require('jose');
const { createOidcClient } = require('./index');

const ISSUER = 'http://localhost:8080/realms/abu-sso';
const CLIENT = 'mock-portal';
const REDIRECT = 'http://localhost:4000/callback';

let privateKey, publicKey;
beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair('RS256'));
});

async function makeTokens({ nonce, aud = CLIENT, iss = ISSUER, roles = ['student'], key = privateKey } = {}) {
  const base = (claims) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setSubject('user-1').setIssuer(iss).setIssuedAt().setExpirationTime('5m');
  const id_token = await base({ nonce, preferred_username: 'student1', name: 'Sample Student' }).setAudience(aud).sign(key);
  const access_token = await base({ realm_access: { roles } }).sign(key);
  return { id_token, access_token, refresh_token: 'refresh-1', expires_in: 300 };
}

function build(fetchImpl) {
  return createOidcClient({
    issuer: ISSUER, clientId: CLIENT, redirectUri: REDIRECT,
    postLogoutRedirectUri: 'http://localhost:4000/',
    jwks: async () => publicKey, fetchImpl,
  });
}

describe('buildLoginRedirect', () => {
  test('sends the browser to the IdP with PKCE (S256), state and nonce', () => {
    const session = {};
    const url = new URL(build().buildLoginRedirect(session));
    expect(url.origin + url.pathname).toBe(`${ISSUER}/protocol/openid-connect/auth`);
    const p = url.searchParams;
    expect(p.get('client_id')).toBe(CLIENT);
    expect(p.get('response_type')).toBe('code');
    expect(p.get('redirect_uri')).toBe(REDIRECT);
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toBeTruthy();
    expect(p.get('state')).toBe(session.oidc.state);
    expect(p.get('nonce')).toBe(session.oidc.nonce);
  });

  test('uses a fresh state and verifier every time', () => {
    const a = {}, b = {};
    const c = build();
    c.buildLoginRedirect(a); c.buildLoginRedirect(b);
    expect(a.oidc.state).not.toBe(b.oidc.state);
    expect(a.oidc.verifier).not.toBe(b.oidc.verifier);
  });
});

describe('handleCallback', () => {
  async function happyPath(overrides = {}) {
    const session = {};
    let nonce;
    const client = build(async (url, init) => {
      client.lastRequest = { url, init };
      return { ok: true, json: async () => makeTokens({ nonce, ...overrides.tokens }) };
    });
    const loginUrl = new URL(client.buildLoginRedirect(session));
    nonce = session.oidc.nonce; // the IdP echoes back the nonce it was given
    return { client, session, loginUrl };
  }

  test('returns the user and roles after a valid code exchange', async () => {
    const { client, session } = await happyPath();
    const state = session.oidc.state;
    const user = await client.handleCallback(session, { code: 'abc', state });
    expect(user).toMatchObject({ id: 'user-1', username: 'student1', name: 'Sample Student', roles: ['student'] });
    expect(typeof user.idToken).toBe('string');
    expect(session.oidc).toBeUndefined();
  });

  test('returns the tokens so a server-side session can call APIs for the user', async () => {
    const { client, session } = await happyPath();
    const before = Date.now();
    const user = await client.handleCallback(session, { code: 'abc', state: session.oidc.state });
    expect(user.tokens.refreshToken).toBe('refresh-1');
    expect(typeof user.tokens.accessToken).toBe('string');
    expect(user.tokens.expiresAt).toBeGreaterThanOrEqual(before + 299_000);
    expect(user.tokens.expiresAt).toBeLessThanOrEqual(Date.now() + 301_000);
  });

  test('sends the PKCE verifier that matches the earlier challenge', async () => {
    const { client, session, loginUrl } = await happyPath();
    await client.handleCallback(session, { code: 'abc', state: session.oidc.state });
    const body = new URLSearchParams(client.lastRequest.init.body);
    const challenge = crypto.createHash('sha256').update(body.get('code_verifier')).digest('base64url');
    expect(challenge).toBe(loginUrl.searchParams.get('code_challenge'));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('abc');
  });

  test('rejects a state mismatch (CSRF protection)', async () => {
    const { client, session } = await happyPath();
    await expect(client.handleCallback(session, { code: 'abc', state: 'wrong' })).rejects.toThrow('state_mismatch');
  });

  test('rejects a callback with no login in progress', async () => {
    const { client } = await happyPath();
    await expect(client.handleCallback({}, { code: 'abc', state: 'x' })).rejects.toThrow('no_login_in_progress');
  });

  test('rejects an error returned by the IdP', async () => {
    const { client, session } = await happyPath();
    await expect(client.handleCallback(session, { error: 'access_denied', state: session.oidc.state })).rejects.toThrow('idp_error');
  });

  test('rejects a missing code', async () => {
    const { client, session } = await happyPath();
    await expect(client.handleCallback(session, { state: session.oidc.state })).rejects.toThrow('missing_code');
  });

  test('rejects when the token exchange fails', async () => {
    const session = {};
    const client = build(async () => ({ ok: false, json: async () => ({}) }));
    client.buildLoginRedirect(session);
    await expect(client.handleCallback(session, { code: 'abc', state: session.oidc.state })).rejects.toThrow('token_exchange_failed');
  });

  test('rejects an ID token with the wrong nonce (replay protection)', async () => {
    const { client, session } = await happyPath({ tokens: { nonce: 'not-the-nonce' } });
    await expect(client.handleCallback(session, { code: 'abc', state: session.oidc.state })).rejects.toThrow();
  });

  test('rejects an ID token issued for a different client (audience)', async () => {
    const { client, session } = await happyPath({ tokens: { aud: 'some-other-app' } });
    await expect(client.handleCallback(session, { code: 'abc', state: session.oidc.state })).rejects.toThrow();
  });

  test('rejects tokens from the wrong issuer', async () => {
    const { client, session } = await happyPath({ tokens: { iss: 'http://evil.example/realms/x' } });
    await expect(client.handleCallback(session, { code: 'abc', state: session.oidc.state })).rejects.toThrow();
  });

  test('rejects tokens signed with a different key', async () => {
    const other = await generateKeyPair('RS256');
    const { client, session } = await happyPath({ tokens: { key: other.privateKey } });
    await expect(client.handleCallback(session, { code: 'abc', state: session.oidc.state })).rejects.toThrow();
  });
});

describe('buildLogoutUrl', () => {
  test('includes the ID token hint when given, so the IdP ends the session without asking', () => {
    const url = new URL(build().buildLogoutUrl('some.id.token'));
    expect(url.searchParams.get('id_token_hint')).toBe('some.id.token');
  });

  test('points to the IdP logout endpoint with the post-logout redirect', () => {
    const url = new URL(build().buildLogoutUrl());
    expect(url.pathname).toBe('/realms/abu-sso/protocol/openid-connect/logout');
    expect(url.searchParams.get('client_id')).toBe(CLIENT);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('http://localhost:4000/');
  });
});

describe('refresh', () => {
  test('exchanges a refresh token for new tokens', async () => {
    let sent;
    const client = build(async (url, init) => {
      sent = { url, body: new URLSearchParams(init.body) };
      return { ok: true, json: async () => ({ access_token: 'new-access', refresh_token: 'refresh-2', expires_in: 300 }) };
    });
    const t = await client.refresh('refresh-1');
    expect(sent.url).toBe(`${ISSUER}/protocol/openid-connect/token`);
    expect(sent.body.get('grant_type')).toBe('refresh_token');
    expect(sent.body.get('refresh_token')).toBe('refresh-1');
    expect(sent.body.get('client_id')).toBe(CLIENT);
    expect(t).toMatchObject({ accessToken: 'new-access', refreshToken: 'refresh-2' });
    expect(t.expiresAt).toBeGreaterThan(Date.now() + 290_000);
  });

  test('keeps the old refresh token if the server does not send a new one', async () => {
    const client = build(async () => ({ ok: true, json: async () => ({ access_token: 'a', expires_in: 300 }) }));
    expect((await client.refresh('refresh-1')).refreshToken).toBe('refresh-1');
  });

  test('fails when the server refuses or sends no access token', async () => {
    await expect(build(async () => ({ ok: false, json: async () => ({}) })).refresh('x')).rejects.toThrow('refresh_failed');
    await expect(build(async () => ({ ok: true, json: async () => ({}) })).refresh('x')).rejects.toThrow('refresh_failed');
    await expect(build(async () => { throw new Error('network'); }).refresh('x')).rejects.toThrow('refresh_failed');
  });

  test('refuses an empty refresh token without calling the server', async () => {
    const fetchImpl = jest.fn();
    await expect(build(fetchImpl).refresh('')).rejects.toThrow('refresh_failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
