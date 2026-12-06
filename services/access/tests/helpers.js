'use strict';
const crypto = require('crypto');
const { Pool } = require('pg');

const makePool = () => new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 20 });
const newUser = () => crypto.randomUUID();
const makeKeys = () => crypto.generateKeyPairSync('ed25519');

async function locationId(pool, name) {
  const { rows } = await pool.query('SELECT location_id FROM access.access_locations WHERE name = $1', [name]);
  return rows[0].location_id;
}
async function events(pool, userId) {
  const { rows } = await pool.query(
    `SELECT e.result, e.reason FROM access.access_events e
       JOIN access.qr_credentials c USING (credential_id)
      WHERE c.user_id = $1 ORDER BY e.scanned_at, e.event_id`,
    [userId]
  );
  return rows;
}
async function outbox(pool, userId) {
  const { rows } = await pool.query('SELECT event_type, payload FROM access.outbox WHERE user_id = $1 ORDER BY created_at, event_id', [userId]);
  return rows;
}

module.exports = { makePool, newUser, makeKeys, locationId, events, outbox };
