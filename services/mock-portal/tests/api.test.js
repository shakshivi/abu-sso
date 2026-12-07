'use strict';
const { createApiClient, SessionExpiredError } = require('../src/api');

const SERVICES = { wallet: 'http://wallet.test', access: 'http://access.test' };
const sessionWith = (tokens) => ({ session: { user: { tokens } } });
const fresh = () => ({ accessToken: 'tok-1', refreshToken: 'ref-1', expiresAt: Date.now() + 200_000 });
const reply = (status, body) => async () => ({ status, json: async () => body });

describe('API client (backend for frontend)', () => {
  test('calls the service with the signed-in user\'s access token and returns status and body', async () => {
    const fetchImpl = jest.fn(reply(200, { balance: '10.00' }));
    const api = createApiClient({ oidc: {}, fetchImpl, services: SERVICES });
    const r = await api.call(sessionWith(fresh()), 'wallet', '/wallet/balance');
    expect(r).toEqual({ status: 200, body: { balance: '10.00' } });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://wallet.test/wallet/balance');
    expect(init.headers.authorization).toBe('Bearer tok-1');
    expect(init.method).toBe('GET');
  });

  test('sends a JSON body and extra headers such as the idempotency key', async () => {
    const fetchImpl = jest.fn(reply(201, {}));
    const api = createApiClient({ oidc: {}, fetchImpl, services: SERVICES });
    await api.call(sessionWith(fresh()), 'wallet', '/wallet/topups', { method: 'POST', body: { amount: '5' }, headers: { 'Idempotency-Key': 'abc12345' } });
    const init = fetchImpl.mock.calls[0][1];
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"amount":"5"}');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['Idempotency-Key']).toBe('abc12345');
  });

  test('refreshes the token shortly before it expires and remembers the new one', async () => {
    const tokens = { accessToken: 'old', refreshToken: 'ref-1', expiresAt: Date.now() + 10_000 };
    const req = sessionWith(tokens);
    const oidc = { refresh: jest.fn(async () => ({ accessToken: 'new', refreshToken: 'ref-2', expiresAt: Date.now() + 300_000 })) };
    const fetchImpl = jest.fn(reply(200, {}));
    await createApiClient({ oidc, fetchImpl, services: SERVICES }).call(req, 'access', '/access/locations');
    expect(oidc.refresh).toHaveBeenCalledWith('ref-1');
    expect(fetchImpl.mock.calls[0][1].headers.authorization).toBe('Bearer new');
    expect(req.session.user.tokens).toMatchObject({ accessToken: 'new', refreshToken: 'ref-2' });
  });

  test('does not refresh a token that is still fresh', async () => {
    const oidc = { refresh: jest.fn() };
    await createApiClient({ oidc, fetchImpl: reply(200, {}), services: SERVICES }).call(sessionWith(fresh()), 'wallet', '/wallet/balance');
    expect(oidc.refresh).not.toHaveBeenCalled();
  });

  test('if the refresh fails the session is over (SessionExpiredError), and no request is sent', async () => {
    const tokens = { accessToken: 'old', refreshToken: 'ref-1', expiresAt: Date.now() - 1000 };
    const oidc = { refresh: jest.fn(async () => { throw new Error('refresh_failed'); }) };
    const fetchImpl = jest.fn();
    await expect(createApiClient({ oidc, fetchImpl, services: SERVICES }).call(sessionWith(tokens), 'wallet', '/wallet/balance')).rejects.toBeInstanceOf(SessionExpiredError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('a session with no tokens counts as expired', async () => {
    const api = createApiClient({ oidc: {}, fetchImpl: jest.fn(), services: SERVICES });
    await expect(api.call({ session: {} }, 'wallet', '/wallet/balance')).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(api.call(sessionWith(undefined), 'wallet', '/wallet/balance')).rejects.toBeInstanceOf(SessionExpiredError);
  });

  test('simultaneous calls share one refresh instead of refreshing many times', async () => {
    const req = sessionWith({ accessToken: 'old', refreshToken: 'ref-1', expiresAt: Date.now() - 1 });
    const oidc = { refresh: jest.fn(async () => { await new Promise((r) => setTimeout(r, 30)); return { accessToken: 'new', refreshToken: 'ref-2', expiresAt: Date.now() + 300_000 }; }) };
    const api = createApiClient({ oidc, fetchImpl: reply(200, {}), services: SERVICES });
    await Promise.all([api.call(req, 'wallet', '/a'), api.call(req, 'wallet', '/b'), api.call(req, 'access', '/c')]);
    expect(oidc.refresh).toHaveBeenCalledTimes(1);
  });

  test('a service that is down gives a 502 result instead of an exception', async () => {
    const api = createApiClient({ oidc: {}, fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, services: SERVICES });
    expect(await api.call(sessionWith(fresh()), 'wallet', '/wallet/balance')).toEqual({ status: 502, body: { error: 'service_unavailable' } });
  });

  test('a reply that is not JSON gives a null body', async () => {
    const api = createApiClient({ oidc: {}, fetchImpl: async () => ({ status: 500, json: async () => { throw new Error('bad json'); } }), services: SERVICES });
    expect(await api.call(sessionWith(fresh()), 'wallet', '/x')).toEqual({ status: 500, body: null });
  });

  test('refuses unknown services and paths that do not start with a slash (no request forgery to other hosts)', async () => {
    const fetchImpl = jest.fn();
    const api = createApiClient({ oidc: {}, fetchImpl, services: SERVICES });
    await expect(api.call(sessionWith(fresh()), 'billing', '/x')).rejects.toThrow('unknown_service');
    await expect(api.call(sessionWith(fresh()), 'wallet', '//evil.example/x')).rejects.toThrow('invalid_path');
    await expect(api.call(sessionWith(fresh()), 'wallet', 'http://evil.example/x')).rejects.toThrow('invalid_path');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
