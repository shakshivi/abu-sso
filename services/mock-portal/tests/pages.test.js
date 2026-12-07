'use strict';
const { build, login, csrf, csrfFrom, fakeApi, person, SECRET_TOKEN, baseConfig, request } = require('./helpers');
const { SessionExpiredError } = require('../src/api');

const student = person();
const staff = person({ username: 'staff1', name: 'Sample Staff', roles: ['staff'] });
const admin = person({ username: 'admin1', name: 'Sample Admin', roles: ['admin'] });
const gate = person({ username: 'gate1', name: 'Sample Gate', roles: ['verifier'] });
const UUID = '11111111-1111-4111-8111-111111111111';

const walletRoutes = (over = {}) => ({
  'GET wallet /wallet/balance': { status: 200, body: { balance: '250.00', status: 'active' } },
  'GET wallet /wallet/providers': { status: 200, body: { providers: [{ provider_id: UUID, name: 'Printing Centre' }, { provider_id: '22222222-2222-4222-8222-222222222222', name: '<b>Evil</b> Shop' }] } },
  'GET wallet /wallet/transactions?limit=10': { status: 200, body: { transactions: [{ txn_id: 't1', type: 'topup', amount: '250.00', provider_name: null, created_at: '2026-12-06T10:15:00.000Z' }] } },
  ...over,
});

describe('generic behaviour', () => {
  test('the user\'s access token never appears in any page', async () => {
    const { agent } = build({ user: student, api: fakeApi(walletRoutes()), modules: ['wallet', 'id'] });
    await login(agent);
    for (const path of ['/', '/wallet', '/id']) {
      const res = await agent.get(path);
      expect(res.text).not.toContain(SECRET_TOKEN);
    }
  });

  test('static scripts are served from this site only', async () => {
    const { agent } = build({ modules: ['id'] });
    const res = await agent.get('/static/digital-id.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
  });

  test('the page security policy allows scripts from this site only (no inline scripts)', async () => {
    const { agent } = build();
    const csp = (await agent.get('/')).headers['content-security-policy'];
    expect(csp).toMatch(/script-src 'self'(;|$)/);
  });

  test('navigation shows only the links the user\'s roles allow', async () => {
    const config = { ...baseConfig, nav: [{ href: '/wallet', label: 'Wallet', roles: ['student', 'staff'] }, { href: '/admin', label: 'Admin console', roles: ['admin'] }] };
    const s = build({ user: student, config });
    await login(s.agent);
    const home = (await s.agent.get('/')).text;
    expect(home).toContain('href="/wallet"');
    expect(home).not.toContain('Admin console');
  });

  test('an unexpected error shows a generic page and no details', async () => {
    const api = fakeApi({ 'GET wallet /wallet/balance': new Error('secret database password') });
    const { agent } = build({ user: student, api, modules: ['wallet'] });
    await login(agent);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await agent.get('/wallet');
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('secret');
  });

  test('an expired session sends the user back to sign in', async () => {
    const api = fakeApi({ 'GET wallet /wallet/balance': new SessionExpiredError() });
    const { agent } = build({ user: student, api, modules: ['wallet'] });
    await login(agent);
    const res = await agent.get('/wallet');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login');
    expect((await agent.get('/')).text).toContain('href="/login"');
  });
});

describe('wallet page (UC-02)', () => {
  const setup = (user = student, routes = walletRoutes()) => build({ user, api: fakeApi(routes), modules: ['wallet'] });

  test('anonymous visitors are sent to sign in; administrators are forbidden', async () => {
    const a = setup();
    expect((await a.agent.get('/wallet')).headers.location).toBe('/login');
    const b = setup(admin);
    await login(b.agent);
    expect((await b.agent.get('/wallet')).status).toBe(403);
  });

  test('shows the balance, providers and recent history', async () => {
    const { agent } = setup();
    await login(agent);
    const html = (await agent.get('/wallet')).text;
    expect(html).toContain('250.00');
    expect(html).toContain('Printing Centre');
    expect(html).toContain('2026-12-06 10:15');
    expect(html).toContain('topup');
  });

  test('staff members can use the wallet page too', async () => {
    const { agent } = setup(staff);
    await login(agent);
    expect((await agent.get('/wallet')).status).toBe(200);
  });

  test('provider names are escaped (no script injection)', async () => {
    const { agent } = setup();
    await login(agent);
    const html = (await agent.get('/wallet')).text;
    expect(html).not.toContain('<b>Evil</b>');
    expect(html).toContain('&lt;b&gt;Evil&lt;/b&gt;');
  });

  test('each form carries its own one-time idempotency key, new on every page load', async () => {
    const { agent } = setup();
    await login(agent);
    const keys = (html) => [...html.matchAll(/name="key" value="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
    const first = keys((await agent.get('/wallet')).text);
    const second = keys((await agent.get('/wallet')).text);
    expect(first).toHaveLength(2);
    expect(new Set([...first, ...second]).size).toBe(4);
  });

  test('a top-up without the CSRF token is blocked and nothing is sent to the wallet service', async () => {
    const { agent, api } = setup();
    await login(agent);
    const res = await agent.post('/wallet/topup').type('form').send({ amount: '100', key: 'abcdefgh-1234' });
    expect(res.status).toBe(403);
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  test('a top-up is forwarded with the form\'s idempotency key, then shows a confirmation once', async () => {
    const routes = walletRoutes({ 'POST wallet /wallet/topups': { status: 201, body: { transaction: { txn_id: 't2' }, balance: '350.00' } } });
    const { agent, api } = setup(student, routes);
    await login(agent);
    const token = await csrf(agent, '/wallet');
    const res = await agent.post('/wallet/topup').type('form').send({ _csrf: token, amount: '100', key: 'key-topup-0001' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/wallet');
    const sent = api.calls.find((c) => c.method === 'POST');
    expect(sent).toMatchObject({ service: 'wallet', path: '/wallet/topups', body: { amount: '100' }, headers: { 'Idempotency-Key': 'key-topup-0001' } });
    const page = (await agent.get('/wallet')).text;
    expect(page).toContain('Top-up of 100 successful');
    expect(page).toContain('350.00');
    expect((await agent.get('/wallet')).text).not.toContain('Top-up of 100 successful');
  });

  test('resubmitting the same form (double click or refresh) forwards the same key, so it is not charged twice', async () => {
    const routes = walletRoutes({ 'POST wallet /wallet/topups': { status: 200, body: { transaction: { txn_id: 't2' }, balance: '350.00' } } });
    const { agent, api } = setup(student, routes);
    await login(agent);
    const token = await csrf(agent, '/wallet');
    await agent.post('/wallet/topup').type('form').send({ _csrf: token, amount: '100', key: 'key-topup-0001' });
    await agent.post('/wallet/topup').type('form').send({ _csrf: token, amount: '100', key: 'key-topup-0001' });
    const keys = api.calls.filter((c) => c.method === 'POST').map((c) => c.headers['Idempotency-Key']);
    expect(keys).toEqual(['key-topup-0001', 'key-topup-0001']);
    expect((await agent.get('/wallet')).text).toContain('already processed');
  });

  test('a payment forwards the provider and amount', async () => {
    const routes = walletRoutes({ 'POST wallet /wallet/payments': { status: 201, body: { transaction: { txn_id: 't3' }, balance: '99.50' } } });
    const { agent, api } = setup(student, routes);
    await login(agent);
    const token = await csrf(agent, '/wallet');
    await agent.post('/wallet/pay').type('form').send({ _csrf: token, providerId: UUID, amount: '150.50', key: 'key-pay-000001' });
    expect(api.calls.find((c) => c.path === '/wallet/payments')).toMatchObject({ body: { providerId: UUID, amount: '150.50' }, headers: { 'Idempotency-Key': 'key-pay-000001' } });
    expect((await agent.get('/wallet')).text).toContain('Payment of 150.50 successful');
  });

  test.each([
    [400, 'invalid_amount', 'valid amount'],
    [402, 'insufficient_funds', 'Not enough balance'],
    [403, 'wallet_suspended', 'suspended'],
    [404, 'unknown_provider', 'service you chose'],
    [502, 'service_unavailable', 'not available'],
  ])('an API error %s %s is explained in plain words', async (status, code, text) => {
    const routes = walletRoutes({ 'POST wallet /wallet/payments': { status, body: { error: code } } });
    const { agent } = setup(student, routes);
    await login(agent);
    const token = await csrf(agent, '/wallet');
    await agent.post('/wallet/pay').type('form').send({ _csrf: token, providerId: UUID, amount: '1', key: 'key-pay-000002' });
    expect((await agent.get('/wallet')).text).toContain(text);
  });

  test('oversized or missing form fields are rejected before calling the wallet service', async () => {
    const { agent, api } = setup();
    await login(agent);
    const token = await csrf(agent, '/wallet');
    await agent.post('/wallet/topup').type('form').send({ _csrf: token, amount: '1'.repeat(40), key: 'key-topup-0003' });
    await agent.post('/wallet/pay').type('form').send({ _csrf: token, amount: '5' });
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  test('if the wallet service is down the page says so instead of failing', async () => {
    const down = { status: 502, body: { error: 'service_unavailable' } };
    const { agent } = setup(student, { 'GET wallet /wallet/balance': down, 'GET wallet /wallet/providers': down, 'GET wallet /wallet/transactions?limit=10': down });
    await login(agent);
    const res = await agent.get('/wallet');
    expect(res.status).toBe(200);
    expect(res.text).toContain('not available');
  });
});

describe('digital ID page (UC-03)', () => {
  const qrOk = { status: 200, body: { token: 'abu1.payload.sig', expiresAt: '2026-12-06T10:16:00.000Z', qrSvg: '<svg></svg>' } };
  const setup = (user = student, routes = { 'POST access /access/qr-token': qrOk }) => build({ user, api: fakeApi(routes), modules: ['id'] });
  const JSON_HEADERS = { Accept: 'application/json' };

  test('shows the signed-in user\'s id (for the admin to grant access) and loads the script from this site', async () => {
    const { agent } = setup();
    await login(agent);
    const html = (await agent.get('/id')).text;
    expect(html).toContain(student.id);
    expect(html).toContain('src="/static/digital-id.js"');
    expect(csrfFrom(html)).toBeTruthy();
  });

  test('administrators and anonymous visitors cannot use the page', async () => {
    const a = setup(admin);
    await login(a.agent);
    expect((await a.agent.get('/id')).status).toBe(403);
    expect((await setup().agent.get('/id')).headers.location).toBe('/login');
  });

  test('getting a QR requires the CSRF token (it is a state-changing request)', async () => {
    const { agent } = setup();
    await login(agent);
    const res = await agent.post('/id/qr').set(JSON_HEADERS);
    expect(res.status).toBe(403);
  });

  test('returns the QR code and token, never the access token, and is not cached', async () => {
    const { agent, api } = setup();
    await login(agent);
    const token = await csrf(agent, '/id');
    const res = await agent.post('/id/qr').set(JSON_HEADERS).set('X-CSRF-Token', token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ token: 'abu1.payload.sig', expiresAt: '2026-12-06T10:16:00.000Z', qrSvg: '<svg></svg>' });
    expect(JSON.stringify(res.body)).not.toContain(SECRET_TOKEN);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(api.calls[0]).toMatchObject({ service: 'access', path: '/access/qr-token', method: 'POST' });
  });

  test('anonymous and administrator requests get JSON errors, not redirects', async () => {
    const anon = setup();
    const r1 = await anon.agent.post('/id/qr').set(JSON_HEADERS);
    expect(r1.status).toBe(401);
    const a = setup(admin);
    await login(a.agent);
    const token = await csrf(a.agent, '/');
    const r2 = await a.agent.post('/id/qr').set(JSON_HEADERS).set('X-CSRF-Token', token);
    expect(r2.status).toBe(403);
    expect(r2.body.error).toBe('forbidden');
  });

  test('a revoked ID is explained to the student', async () => {
    const { agent } = setup(student, { 'POST access /access/qr-token': { status: 403, body: { error: 'credential_revoked' } } });
    await login(agent);
    const token = await csrf(agent, '/id');
    const res = await agent.post('/id/qr').set(JSON_HEADERS).set('X-CSRF-Token', token);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'credential_revoked' });
    expect(res.body.message).toMatch(/revoked/i);
  });

  test('an expired session gives a 401 so the page can send the user to sign in', async () => {
    const { agent } = setup(student, { 'POST access /access/qr-token': new SessionExpiredError() });
    await login(agent);
    const token = await csrf(agent, '/id');
    const res = await agent.post('/id/qr').set(JSON_HEADERS).set('X-CSRF-Token', token);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('session_expired');
  });
});

describe('admin console', () => {
  const adminRoutes = (over = {}) => ({
    'GET access /access/locations': { status: 200, body: { locations: [{ location_id: 1, name: 'Hostel A' }, { location_id: 2, name: 'Main Library' }] } },
    'GET access /access/events?limit=10': { status: 200, body: { events: [{ result: 'denied', reason: 'expired', location_name: 'Hostel A', user_id: UUID, scanned_at: '2026-12-06T09:00:00.000Z' }] } },
    'GET audit /audit/logs?limit=10': { status: 200, body: { logs: [{ source_service: 'wallet', event_type: 'PaymentCompleted', user_id: UUID, created_at: '2026-12-06T08:30:00.000Z' }] } },
    ...over,
  });
  const setup = (user = admin, routes = adminRoutes()) => build({ user, api: fakeApi(routes), modules: ['admin'] });

  test('only administrators may open it', async () => {
    const s = setup(student);
    await login(s.agent);
    expect((await s.agent.get('/admin')).status).toBe(403);
    expect((await setup().agent.get('/admin')).headers.location).toBe('/login');
  });

  test('shows the gates, recent scans and recent audit events', async () => {
    const { agent } = setup();
    await login(agent);
    const html = (await agent.get('/admin')).text;
    expect(html).toContain('Main Library');
    expect(html).toContain('expired');
    expect(html).toContain('PaymentCompleted');
    expect(html).toContain('2026-12-06 09:00');
  });

  test('still works when the audit service is down', async () => {
    const { agent } = setup(admin, adminRoutes({ 'GET audit /audit/logs?limit=10': { status: 502, body: { error: 'service_unavailable' } } }));
    await login(agent);
    const res = await agent.get('/admin');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Audit log is not available');
  });

  test('granting access sends the user, gate and optional end date (CSRF required)', async () => {
    const routes = adminRoutes({ 'POST access /access/entitlements': { status: 201, body: {} } });
    const { agent, api } = setup(admin, routes);
    await login(agent);
    expect((await agent.post('/admin/entitlement').type('form').send({ userId: UUID, locationId: '1' })).status).toBe(403);
    const token = await csrf(agent, '/admin');
    await agent.post('/admin/entitlement').type('form').send({ _csrf: token, userId: UUID, locationId: '1', validUntil: '2027-06-30' });
    expect(api.calls.find((c) => c.path === '/access/entitlements')).toMatchObject({ method: 'POST', body: { userId: UUID, locationId: 1, validUntil: '2027-06-30' } });
    expect((await agent.get('/admin')).text).toContain('Access granted');
  });

  test('an empty end date is left out, and a bad user id is rejected locally', async () => {
    const routes = adminRoutes({ 'POST access /access/entitlements': { status: 201, body: {} } });
    const { agent, api } = setup(admin, routes);
    await login(agent);
    const token = await csrf(agent, '/admin');
    await agent.post('/admin/entitlement').type('form').send({ _csrf: token, userId: UUID, locationId: '2', validUntil: '' });
    expect(api.calls.find((c) => c.path === '/access/entitlements').body).toEqual({ userId: UUID, locationId: 2 });
    const before = api.calls.length;
    await agent.post('/admin/entitlement').type('form').send({ _csrf: token, userId: 'not-a-uuid', locationId: '2' });
    expect(api.calls.length).toBe(before);
    expect((await agent.get('/admin')).text).toContain('valid user id');
  });

  test('revoking a credential calls the right route; a malformed id never reaches the URL', async () => {
    const routes = adminRoutes({ [`POST access /access/credentials/${UUID}/revoke`]: { status: 200, body: { status: 'revoked' } } });
    const { agent, api } = setup(admin, routes);
    await login(agent);
    const token = await csrf(agent, '/admin');
    await agent.post('/admin/revoke').type('form').send({ _csrf: token, userId: UUID });
    expect(api.calls.some((c) => c.path === `/access/credentials/${UUID}/revoke` && c.method === 'POST')).toBe(true);
    expect((await agent.get('/admin')).text).toContain('revoked');
    const before = api.calls.length;
    await agent.post('/admin/revoke').type('form').send({ _csrf: token, userId: '../../etc/passwd' });
    expect(api.calls.length).toBe(before);
  });

  test('API errors are explained in plain words', async () => {
    const routes = adminRoutes({ [`POST access /access/credentials/${UUID}/revoke`]: { status: 404, body: { error: 'no_credential' } } });
    const { agent } = setup(admin, routes);
    await login(agent);
    const token = await csrf(agent, '/admin');
    await agent.post('/admin/revoke').type('form').send({ _csrf: token, userId: UUID });
    expect((await agent.get('/admin')).text).toContain('has no digital ID');
  });
});

describe('mock gate', () => {
  const locations = { 'GET access /access/locations': { status: 200, body: { locations: [{ location_id: 1, name: 'Hostel A' }, { location_id: 2, name: 'Main Library' }] } } };
  const setup = (user = gate, routes = locations) => build({ user, api: fakeApi(routes), modules: ['gate'] });
  const scan = async (agent, fields) => agent.post('/scan').type('form').send({ _csrf: await csrf(agent, '/scan'), ...fields });

  test('only gate operators may scan', async () => {
    const s = setup(student);
    await login(s.agent);
    expect((await s.agent.get('/scan')).status).toBe(403);
    expect((await setup().agent.get('/scan')).headers.location).toBe('/login');
  });

  test('shows the gate list and a box for the QR text', async () => {
    const { agent } = setup();
    await login(agent);
    const html = (await agent.get('/scan')).text;
    expect(html).toContain('Hostel A');
    expect(html).toContain('<textarea');
  });

  test('a granted scan shows a clear green result with the student name, once', async () => {
    const routes = { ...locations, 'POST access /access/verify': { status: 200, body: { result: 'granted', name: 'Sample Student', location: 'Hostel A' } } };
    const { agent, api } = setup(gate, routes);
    await login(agent);
    const res = await scan(agent, { token: 'abu1.a.b', locationId: '1' });
    expect(res.status).toBe(302);
    expect(api.calls.find((c) => c.path === '/access/verify')).toMatchObject({ method: 'POST', body: { token: 'abu1.a.b', locationId: 1 } });
    const page = (await agent.get('/scan')).text;
    expect(page).toContain('ACCESS GRANTED');
    expect(page).toContain('Sample Student');
    expect(page).toContain('class="result granted"');
    expect((await agent.get('/scan')).text).not.toContain('class="result granted"');
  });

  test.each([
    ['invalid_token', 'not a valid ABU-SSO code'],
    ['expired', 'expired'],
    ['token_already_used', 'already been used'],
    ['credential_revoked', 'revoked'],
    ['not_entitled', 'not allowed'],
    ['entitlement_expired', 'access has ended'],
  ])('a denied scan (%s) is explained and never shows a name', async (reason, text) => {
    const routes = { ...locations, 'POST access /access/verify': { status: 200, body: { result: 'denied', reason, location: 'Hostel A' } } };
    const { agent } = setup(gate, routes);
    await login(agent);
    await scan(agent, { token: 'abu1.a.b', locationId: '1' });
    const page = (await agent.get('/scan')).text;
    expect(page).toContain('ACCESS DENIED');
    expect(page).toContain('class="result denied"');
    expect(page).toContain(text);
    expect(page).not.toContain('Sample Student');
  });

  test('keeps a short history of recent scans on the page', async () => {
    const routes = { ...locations, 'POST access /access/verify': { status: 200, body: { result: 'granted', name: 'Sample Student', location: 'Hostel A' } } };
    const { agent } = setup(gate, routes);
    await login(agent);
    await scan(agent, { token: 'abu1.a.b', locationId: '1' });
    await scan(agent, { token: 'abu1.c.d', locationId: '1' });
    await agent.get('/scan');
    const page = (await agent.get('/scan')).text;
    expect((page.match(/<li class="history-item/g) || []).length).toBe(2);
  });

  test('an empty or oversized token is rejected before calling the service', async () => {
    const { agent, api } = setup();
    await login(agent);
    await scan(agent, { token: '', locationId: '1' });
    await scan(agent, { token: 'x'.repeat(5000), locationId: '1' });
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  test('a scan without the CSRF token is blocked', async () => {
    const { agent, api } = setup();
    await login(agent);
    const res = await agent.post('/scan').type('form').send({ token: 'abu1.a.b', locationId: '1' });
    expect(res.status).toBe(403);
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  test('an unknown gate or an unreachable service is explained', async () => {
    const down = { ...locations, 'POST access /access/verify': { status: 502, body: { error: 'service_unavailable' } } };
    const { agent } = setup(gate, down);
    await login(agent);
    await scan(agent, { token: 'abu1.a.b', locationId: '1' });
    expect((await agent.get('/scan')).text).toContain('not available');
    const unknown = setup(gate, { ...locations, 'POST access /access/verify': { status: 404, body: { error: 'unknown_location' } } });
    await login(unknown.agent);
    await scan(unknown.agent, { token: 'abu1.a.b', locationId: '1' });
    expect((await unknown.agent.get('/scan')).text).toContain('gate');
  });
});

describe('request helper sanity', () => {
  test('supertest is available', () => {
    expect(typeof request).toBe('function');
  });
});
