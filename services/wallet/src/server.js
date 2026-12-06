'use strict';
const { Pool } = require('pg');
const { createAuth } = require('@abu-sso/auth');
const { createApp } = require('./app');
const { createWalletService } = require('./service');

const issuer = process.env.KEYCLOAK_ISSUER || 'http://localhost:8080/realms/abu-sso';
const port = process.env.PORT || 3001;
const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://abusso:abusso_dev_password@localhost:5432/abusso' });

const app = createApp({ auth: createAuth({ issuer }), walletService: createWalletService({ pool }) });
app.listen(port, () => console.log('wallet service listening on ' + port));
