'use strict';
const request = require('supertest');
const { createApp } = require('../src/app');

const SECRET_TOKEN = 'secret-access-token-do-not-leak';
const person = (over = {}) => ({
  id: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a',
  username: 'student1',
  name: 'Sample Student',
  roles: ['student'],
  idToken: 'idt',
  tokens: { accessToken: SECRET_TOKEN, refreshToken: 'rt', expiresAt: Date.now() + 300_000 },
  ...over,
});

function fakeOidc({ user, fail } = {}) {
  return {
    buildLoginRedirect: jest.fn((session) => { session.oidc = { state: 's1' }; return 'http://idp.test/auth?state=s1'; }),
    handleCallback: jest.fn(async () => { if (fail) throw new Error('state_mismatch'); return user; }),
    buildLogoutUrl: jest.fn(() => 'http://idp.test/logout'),
  };
}

/** A fake API: routes are keyed "METHOD service path". A route can be a result, a function, or an Error to throw. */
function fakeApi(routes = {}) {
  const calls = [];
  return {
    calls,
    call: jest.fn(async (req, service, path, opts = {}) => {
      calls.push({ service, path, method: opts.method || 'GET', body: opts.body, headers: opts.headers });
      const route = routes[`${opts.method || 'GET'} ${service} ${path}`];
      const result = typeof route === 'function' ? route(opts) : route;
      if (result instanceof Error) throw result;
      return result || { status: 404, body: { error: 'not_found' } };
    }),
  };
}

const baseConfig = {
  title: 'Test App',
  nav: [{ href: '/', label: 'Home' }],
  peer: { name: 'Peer App', url: 'http://localhost:9999' },
  restricted: { path: '/reports', title: 'Reports', roles: ['staff', 'admin'] },
};

function build({ user = person(), fail, api = fakeApi(), modules = [], config = baseConfig } = {}) {
  const oidc = fakeOidc({ user, fail });
  const app = createApp({ oidc, config, sessionSecret: 'test-secret', idpOrigin: 'http://idp.test', api, modules });
  return { app, oidc, api, agent: request.agent(app) };
}

const login = async (agent) => {
  await agent.get('/login');
  await agent.get('/callback?code=x&state=s1');
};
/** Reads the CSRF token from a page the way a browser form would send it back. */
const csrfFrom = (html) => (html.match(/name="_csrf" value="([a-f0-9]+)"/) || html.match(/data-csrf="([a-f0-9]+)"/) || [])[1];
const csrf = async (agent, path = '/') => csrfFrom((await agent.get(path)).text);

module.exports = { build, login, csrf, csrfFrom, fakeApi, person, SECRET_TOKEN, baseConfig, request };
