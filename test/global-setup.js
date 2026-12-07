'use strict';
// Runs once before all test suites: rebuilds the TEST database from the project's SQL files.
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

module.exports = async () => {
  const url = process.env.TEST_DATABASE_URL || 'postgres://abusso:abusso_dev_password@localhost:5432/abusso_test';
  process.env.TEST_DATABASE_URL = url;
  const dbName = new URL(url).pathname.replace('/', '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to reset database "${dbName}": the test database name must end with _test`);
  }
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(
      `Cannot reach the test database (${err.message}).\n` +
        'Start it with "docker compose up -d postgres" and create it once with:\n' +
        '  docker compose exec postgres psql -U abusso -d abusso -c "CREATE DATABASE abusso_test"'
    );
  }
  const root = path.join(__dirname, '..', 'db');
  // Paths below are built from this repository's own db folder, never from user input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const run = (file) => client.query(fs.readFileSync(file, 'utf8'));
  await client.query('DROP SCHEMA IF EXISTS core, wallet, access, audit CASCADE');
  await run(path.join(root, 'init.sql'));
  const migrations = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const m of migrations) await run(path.join(root, 'migrations', m));
  await run(path.join(root, 'seed.sql'));
  await client.end();

  // RabbitMQ integration tests run only when a broker is reachable (they are skipped, visibly, otherwise).
  if (!process.env.RABBITMQ_URL) {
    const candidate = 'amqp://guest:guest@localhost:5672';
    try {
      const amqp = require('amqplib');
      const conn = await Promise.race([amqp.connect(candidate), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000))]);
      await conn.close();
      process.env.RABBITMQ_URL = candidate;
    } catch {
      /* no broker: integration tests will be skipped */
    }
  }
};
