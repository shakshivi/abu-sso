'use strict';
const { createOidcClient } = require('@abu-sso/oidc');
const { createApp } = require('./app');
const { createApiClient } = require('./api');

const issuer = process.env.KEYCLOAK_ISSUER || 'http://localhost:8080/realms/abu-sso';
const sessionSecret = process.env.SESSION_SECRET || 'dev-only-change-me';
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET not set: using an insecure development default');

const services = {
  wallet: process.env.WALLET_URL || 'http://localhost:3001',
  access: process.env.ACCESS_URL || 'http://localhost:3002',
  audit: process.env.AUDIT_URL || 'http://localhost:3003',
};

function start({ port, clientId, config, modules = [] }) {
  const origin = `http://localhost:${port}`;
  const oidc = createOidcClient({
    issuer,
    clientId,
    redirectUri: `${origin}/callback`,
    postLogoutRedirectUri: `${origin}/`,
  });
  const api = createApiClient({ oidc, services });
  createApp({ oidc, config, sessionSecret, idpOrigin: new URL(issuer).origin, api, modules }).listen(port, () =>
    console.log(`${config.title} on ${origin}`)
  );
}

module.exports = { start };
