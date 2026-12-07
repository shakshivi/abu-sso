'use strict';
const { Pool } = require('pg');
const { createAuth } = require('@abu-sso/auth');
const { createRelay, createRabbitPublisher } = require('@abu-sso/events');
const { createApp } = require('./app');
const { createAccessService } = require('./service');
const { loadKeys } = require('./qr');

const issuer = process.env.KEYCLOAK_ISSUER || 'http://localhost:8080/realms/abu-sso';
const port = process.env.PORT || 3002;
const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://abusso:abusso_dev_password@localhost:5432/abusso' });
const { privateKey, publicKey } = loadKeys();

const app = createApp({ auth: createAuth({ issuer }), accessService: createAccessService({ pool, privateKey, publicKey }) });
app.listen(port, () => console.log('access service listening on ' + port));

// Forward audit events (written in the same transaction as each change) to RabbitMQ. If the broker is down the
// service keeps working and the events wait safely in the outbox table until it is back.
const publisher = createRabbitPublisher({ url: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672', source: 'access' });
createRelay({ pool, table: 'access.outbox', source: 'access', publisher }).start(2000);
