'use strict';
const { Pool } = require('pg');
const { createAuth } = require('@abu-sso/auth');
const { startRabbitConsumer } = require('@abu-sso/events');
const { createApp } = require('./app');
const { createAuditService } = require('./service');

const issuer = process.env.KEYCLOAK_ISSUER || 'http://localhost:8080/realms/abu-sso';
const port = process.env.PORT || 3003;
const rabbitUrl = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://abusso:abusso_dev_password@localhost:5432/abusso' });
const auditService = createAuditService({ pool });

createApp({ auth: createAuth({ issuer }), auditService }).listen(port, () => console.log('audit service listening on ' + port));

// Keep listening for events. If RabbitMQ is down or the connection drops, try again every 5 seconds.
async function consume() {
  try {
    const consumer = await startRabbitConsumer({ url: rabbitUrl, handler: (event) => auditService.record(event) });
    console.log('audit consumer connected to RabbitMQ');
    consumer.onClose(() => {
      console.error('audit consumer: connection lost, retrying in 5 s');
      setTimeout(consume, 5000);
    });
  } catch (err) {
    console.error(`audit consumer: cannot connect (${err.message}), retrying in 5 s`);
    setTimeout(consume, 5000);
  }
}
consume();
