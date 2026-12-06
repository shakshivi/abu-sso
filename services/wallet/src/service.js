'use strict';
const crypto = require('crypto');
const { AppError } = require('./errors');
const { parseAmount, validateIdempotencyKey, validateUuid } = require('./money');

const REJECTION_AUDITED = new Set(['insufficient_funds', 'wallet_suspended', 'unknown_provider']);

async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Events are written inside the same transaction as the change (transactional outbox, TRD section 5).
const addEvent = (db, type, userId, payload) =>
  db.query('INSERT INTO wallet.outbox (event_id, event_type, user_id, payload) VALUES ($1, $2, $3, $4)', [
    crypto.randomUUID(),
    type,
    userId,
    JSON.stringify(payload),
  ]);

function createWalletService({ pool }) {
  /** Makes sure the wallet exists, then locks its row so concurrent operations on it run one at a time. */
  async function lockWallet(db, userId) {
    await db.query('INSERT INTO wallet.wallets (wallet_id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [
      crypto.randomUUID(),
      userId,
    ]);
    const { rows } = await db.query('SELECT wallet_id, user_id, balance, status FROM wallet.wallets WHERE user_id = $1 FOR UPDATE', [userId]);
    return rows[0];
  }

  /** Idempotency: the same key from the same wallet returns the original result instead of repeating the operation. */
  async function findReplay(db, wallet, key, expected) {
    const { rows } = await db.query('SELECT * FROM wallet.wallet_transactions WHERE idempotency_key = $1', [`${wallet.wallet_id}:${key}`]);
    const existing = rows[0];
    if (!existing) return null;
    const same =
      existing.type === expected.type && existing.amount === expected.amount && (existing.provider_id || null) === (expected.providerId || null);
    if (!same) throw new AppError(409, 'idempotency_key_reuse');
    return { transaction: existing, balance: wallet.balance, replayed: true };
  }

  async function insertTransaction(db, wallet, { type, amount, providerId, key }) {
    const { rows } = await db.query(
      `INSERT INTO wallet.wallet_transactions (txn_id, wallet_id, provider_id, type, amount, idempotency_key, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'completed') RETURNING *`,
      [crypto.randomUUID(), wallet.wallet_id, providerId || null, type, amount, `${wallet.wallet_id}:${key}`]
    );
    return rows[0];
  }

  async function getWallet(userId) {
    await pool.query('INSERT INTO wallet.wallets (wallet_id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [crypto.randomUUID(), userId]);
    const { rows } = await pool.query('SELECT wallet_id, user_id, balance, status FROM wallet.wallets WHERE user_id = $1', [userId]);
    return rows[0];
  }

  async function topUp({ userId, amount, key }) {
    const amt = parseAmount(amount);
    const k = validateIdempotencyKey(key);
    return withTransaction(pool, async (db) => {
      const wallet = await lockWallet(db, userId);
      if (wallet.status !== 'active') throw new AppError(403, 'wallet_suspended');
      const replay = await findReplay(db, wallet, k, { type: 'topup', amount: amt });
      if (replay) return replay;
      const { rows } = await db.query('UPDATE wallet.wallets SET balance = balance + $2 WHERE wallet_id = $1 RETURNING balance', [wallet.wallet_id, amt]);
      const transaction = await insertTransaction(db, wallet, { type: 'topup', amount: amt, key: k });
      await addEvent(db, 'TopUpCompleted', userId, { txn_id: transaction.txn_id, amount: amt });
      return { transaction, balance: rows[0].balance, replayed: false };
    });
  }

  async function pay({ userId, providerId, amount, key }) {
    const amt = parseAmount(amount);
    const k = validateIdempotencyKey(key);
    validateUuid(providerId, 'invalid_provider');
    try {
      return await withTransaction(pool, async (db) => {
        const wallet = await lockWallet(db, userId);
        if (wallet.status !== 'active') throw new AppError(403, 'wallet_suspended');
        const replay = await findReplay(db, wallet, k, { type: 'payment', amount: amt, providerId });
        if (replay) return replay;
        const provider = await db.query('SELECT provider_id FROM wallet.service_providers WHERE provider_id = $1', [providerId]);
        if (provider.rowCount === 0) throw new AppError(404, 'unknown_provider');
        // One atomic statement: the balance can never go below zero, even under concurrent requests.
        const debit = await db.query('UPDATE wallet.wallets SET balance = balance - $2 WHERE wallet_id = $1 AND balance >= $2 RETURNING balance', [
          wallet.wallet_id,
          amt,
        ]);
        if (debit.rowCount === 0) throw new AppError(402, 'insufficient_funds');
        const transaction = await insertTransaction(db, wallet, { type: 'payment', amount: amt, providerId, key: k });
        await addEvent(db, 'PaymentCompleted', userId, { txn_id: transaction.txn_id, amount: amt, provider_id: providerId });
        return { transaction, balance: debit.rows[0].balance, replayed: false };
      });
    } catch (err) {
      // The failed attempt was rolled back; record the rejection separately so it still reaches the audit log.
      if (err instanceof AppError && REJECTION_AUDITED.has(err.code)) {
        await addEvent(pool, 'PaymentRejected', userId, { reason: err.code, amount: amt, provider_id: providerId }).catch(() => {});
      }
      throw err;
    }
  }

  async function history({ userId, limit = 20, offset = 0 }) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    const wallet = await getWallet(userId);
    const { rows } = await pool.query(
      `SELECT t.txn_id, t.type, t.amount, t.status, t.created_at, t.provider_id, p.name AS provider_name
         FROM wallet.wallet_transactions t
         LEFT JOIN wallet.service_providers p USING (provider_id)
        WHERE t.wallet_id = $1
        ORDER BY t.created_at DESC, t.txn_id DESC
        LIMIT $2 OFFSET $3`,
      [wallet.wallet_id, lim, off]
    );
    return rows;
  }

  async function listProviders() {
    const { rows } = await pool.query('SELECT provider_id, name FROM wallet.service_providers ORDER BY name');
    return rows;
  }

  return { getWallet, topUp, pay, history, listProviders };
}

module.exports = { createWalletService };
