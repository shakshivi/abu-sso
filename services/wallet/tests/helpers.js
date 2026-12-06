'use strict';
const crypto = require('crypto');
const { Pool } = require('pg');

const PRINTING = '11111111-1111-4111-8111-111111111111';
const CAFETERIA = '22222222-2222-4222-8222-222222222222';

function makePool() {
  return new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 20 });
}
const newUser = () => crypto.randomUUID();
const newKey = () => crypto.randomBytes(12).toString('hex');

async function outboxFor(pool, userId) {
  const { rows } = await pool.query('SELECT event_type, payload FROM wallet.outbox WHERE user_id = $1 ORDER BY created_at, event_id', [userId]);
  return rows;
}
async function txnCount(pool, userId) {
  const { rows } = await pool.query(
    'SELECT count(*)::int AS n FROM wallet.wallet_transactions t JOIN wallet.wallets w USING (wallet_id) WHERE w.user_id = $1',
    [userId]
  );
  return rows[0].n;
}

module.exports = { makePool, newUser, newKey, outboxFor, txnCount, PRINTING, CAFETERIA };
