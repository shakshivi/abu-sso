'use strict';

class SessionExpiredError extends Error {
  constructor() {
    super('session_expired');
    this.code = 'SESSION_EXPIRED';
  }
}

const REFRESH_MARGIN_MS = 30_000;

/**
 * Calls the wallet, access and audit services on the signed-in user's behalf (backend-for-frontend).
 * The user's tokens stay in the server-side session; the browser never receives them.
 */
function createApiClient({ oidc, fetchImpl = fetch, services }) {
  const refreshing = new WeakMap(); // session user -> refresh already in progress

  async function accessToken(req) {
    const user = req.session && req.session.user;
    const tokens = user && user.tokens;
    if (!tokens || !tokens.accessToken) throw new SessionExpiredError();
    if (tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) return tokens.accessToken;

    if (!refreshing.has(user)) {
      const attempt = oidc
        .refresh(tokens.refreshToken)
        .then((fresh) => {
          user.tokens = fresh;
          return fresh.accessToken;
        })
        .catch(() => {
          throw new SessionExpiredError();
        })
        .finally(() => refreshing.delete(user));
      refreshing.set(user, attempt);
    }
    return refreshing.get(user);
  }

  async function call(req, service, path, { method = 'GET', body, headers = {} } = {}) {
    // eslint-disable-next-line security/detect-object-injection
    const base = Object.prototype.hasOwnProperty.call(services, service) ? services[service] : undefined;
    if (!base) throw new Error('unknown_service');
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new Error('invalid_path');

    const token = await accessToken(req);
    const init = { method, headers: { authorization: `Bearer ${token}`, ...headers } };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, init);
    } catch {
      return { status: 502, body: { error: 'service_unavailable' } };
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, body: json };
  }

  return { call };
}

module.exports = { createApiClient, SessionExpiredError };
