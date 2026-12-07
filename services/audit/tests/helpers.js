'use strict';
const crypto = require('crypto');
const { Pool } = require('pg');

const makePool = () => new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 10 });
const newUser = () => crypto.randomUUID();
const envelope = (over = {}) => ({
  eventId: crypto.randomUUID(),
  type: 'PaymentCompleted',
  userId: crypto.randomUUID(),
  payload: { amount: '10.00' },
  source: 'wallet',
  occurredAt: new Date().toISOString(),
  ...over,
});

module.exports = { makePool, newUser, envelope };
