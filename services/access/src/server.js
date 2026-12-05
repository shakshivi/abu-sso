'use strict';
const { createAuth } = require('@abu-sso/auth');
const { createApp } = require('./app');

const issuer = process.env.KEYCLOAK_ISSUER || 'http://localhost:8080/realms/abu-sso';
const port = process.env.PORT || 3002;

const app = createApp({ auth: createAuth({ issuer }) });
app.listen(port, () => console.log('access service listening on ' + port));
