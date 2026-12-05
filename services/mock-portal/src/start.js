'use strict';
const { createOidcClient } = require('@abu-sso/oidc');
const { createApp } = require('./app');

const issuer = process.env.KEYCLOAK_ISSUER || 'http://localhost:8080/realms/abu-sso';
const sessionSecret = process.env.SESSION_SECRET || 'dev-only-change-me';
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET not set: using an insecure development default');

function start({ port, clientId, config }) {
  const origin = `http://localhost:${port}`;
  const oidc = createOidcClient({
    issuer,
    clientId,
    redirectUri: `${origin}/callback`,
    postLogoutRedirectUri: `${origin}/`,
  });
  createApp({ oidc, config, sessionSecret, idpOrigin: new URL(issuer).origin }).listen(port, () => console.log(`${config.title} on ${origin}`));
}

module.exports = { start };
