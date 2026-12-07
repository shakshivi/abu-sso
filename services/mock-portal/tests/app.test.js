'use strict';
const request = require('supertest');
const { createApp } = require('../src/app');

const config = {
  title: 'Test Portal',
  peer: { name: 'Peer App', url: 'http://localhost:9999' },
  restricted: { path: '/admin', title: 'Admin console', roles: ['admin'] },
};

function fakeOidc({ user, fail } = {}) {
  return {
    buildLoginRedirect: jest.fn((session) => { session.oidc = { state: 's1' }; return 'http://idp.test/auth?state=s1'; }),
    handleCallback: jest.fn(async () => { if (fail) throw new Error('state_mismatch'); return user; }),
    buildLogoutUrl: jest.fn(() => 'http://idp.test/logout'),
  };
}
const student = { id: 'u1', username: 'student1', name: 'Sample Student', roles: ['student'], idToken: 'idt' };
const admin = { id: 'u2', username: 'admin1', name: 'Sample Admin', roles: ['admin'] };

function build(opts) {
  const oidc = fakeOidc(opts);
  const app = createApp({ oidc, config, sessionSecret: 'test-secret', idpOrigin: 'http://idp.test' });
  return { oidc, app, agent: request.agent(app) };
}
const sid = (res) => ((res.headers['set-cookie'] || []).join(';').match(/abusso\.sid=([^;]+)/) || [])[1];

describe('home page', () => {
  test('shows a sign-in link and no user data when logged out', async () => {
    const { agent } = build({ user: student });
    const res = await agent.get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('href="/login"');
    expect(res.text).not.toContain('student1');
  });

  test('shows the user name and roles when logged in', async () => {
    const { agent } = build({ user: student });
    await agent.get('/callback?code=x&state=s1');
    const res = await agent.get('/');
    expect(res.text).toContain('Sample Student');
    expect(res.text).toContain('student');
    expect(res.text).toContain('Peer App');
  });

  test('escapes user-controlled text (XSS protection)', async () => {
    const evil = { ...student, name: '<script>alert(1)</script>' };
    const { agent } = build({ user: evil });
    await agent.get('/callback?code=x&state=s1');
    const res = await agent.get('/');
    expect(res.text).not.toContain('<script>alert(1)</script>');
    expect(res.text).toContain('&lt;script&gt;');
  });
});

describe('login flow', () => {
  test('GET /login redirects to the identity provider', async () => {
    const { agent, oidc } = build({ user: student });
    const res = await agent.get('/login');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://idp.test/auth?state=s1');
    expect(oidc.buildLoginRedirect).toHaveBeenCalled();
  });

  test('a failed callback shows an error and does not log the user in', async () => {
    const { agent } = build({ fail: true });
    const res = await agent.get('/callback?code=x&state=bad');
    expect(res.status).toBe(400);
    const home = await agent.get('/');
    expect(home.text).toContain('href="/login"');
  });

  test('issues a new session id after login (session fixation protection)', async () => {
    const { agent } = build({ user: student });
    const before = sid(await agent.get('/login'));
    const after = sid(await agent.get('/callback?code=x&state=s1'));
    expect(before).toBeTruthy();
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  });

  test('session cookie is HttpOnly and SameSite=Lax', async () => {
    const { agent } = build({ user: student });
    const res = await agent.get('/login');
    const cookie = res.headers['set-cookie'].join(';');
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });
});

describe('role-based access to the restricted page', () => {
  test('anonymous visitors are sent to log in', async () => {
    const { agent } = build({ user: student });
    const res = await agent.get('/admin');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login');
  });

  test('a student is forbidden (403)', async () => {
    const { agent } = build({ user: student });
    await agent.get('/callback?code=x&state=s1');
    const res = await agent.get('/admin');
    expect(res.status).toBe(403);
  });

  test('an admin is allowed', async () => {
    const { agent } = build({ user: admin });
    await agent.get('/callback?code=x&state=s1');
    const res = await agent.get('/admin');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Admin console');
  });
});

describe('logout', () => {
  const tokenFrom = async (agent) => ((await agent.get('/')).text.match(/name="_csrf" value="([a-f0-9]+)"/) || [])[1];

  test('POST /logout ends the local session and redirects to the IdP logout', async () => {
    const { agent, oidc } = build({ user: student });
    await agent.get('/callback?code=x&state=s1');
    const res = await agent.post('/logout').type('form').send({ _csrf: await tokenFrom(agent) });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://idp.test/logout');
    expect(oidc.buildLogoutUrl).toHaveBeenCalledWith('idt');
    const home = await agent.get('/');
    expect(home.text).toContain('href="/login"');
  });

  test('POST /logout without the CSRF token is blocked and does not log the user out', async () => {
    const { agent } = build({ user: student });
    await agent.get('/callback?code=x&state=s1');
    const res = await agent.post('/logout');
    expect(res.status).toBe(403);
    expect((await agent.get('/')).text).toContain('Sample Student');
  });

  test('POST /logout with a wrong CSRF token is blocked', async () => {
    const { agent } = build({ user: student });
    await agent.get('/callback?code=x&state=s1');
    await tokenFrom(agent);
    const res = await agent.post('/logout').type('form').send({ _csrf: 'deadbeef' });
    expect(res.status).toBe(403);
  });

  test('GET /logout is not allowed (prevents logout by link or image)', async () => {
    const { agent } = build({ user: student });
    const res = await agent.get('/logout');
    expect(res.status).toBe(404);
  });
});

describe('security headers', () => {
  test('CSP lets the sign-out form redirect to the identity provider', async () => {
    const { agent } = build({ user: student });
    const res = await agent.get('/');
    expect(res.headers['content-security-policy']).toMatch(/form-action 'self' http:\/\/idp\.test/);
  });

  test('hides the framework and sets standard protections', async () => {
    const { agent } = build({ user: student });
    const res = await agent.get('/');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
