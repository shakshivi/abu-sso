'use strict';
const crypto = require('crypto');
const { AppError } = require('./errors');
const { signToken, verifyToken, QrError } = require('./qr');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

// Audit events are written in the same transaction as the change (transactional outbox, TRD section 5).
const addEvent = (db, type, userId, payload) =>
  db.query('INSERT INTO access.outbox (event_id, event_type, user_id, payload) VALUES ($1, $2, $3, $4)', [
    crypto.randomUUID(),
    type,
    userId,
    JSON.stringify(payload),
  ]);

function createAccessService({ pool, privateKey, publicKey, now = Date.now, ttlSeconds = 60 }) {
  /** FR-09: a signed, short-lived QR token for the caller. The credential is created on first use. */
  async function issueToken({ userId, name }) {
    return withTransaction(pool, async (db) => {
      await db.query('INSERT INTO access.qr_credentials (credential_id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [crypto.randomUUID(), userId]);
      const { rows } = await db.query('SELECT credential_id, status FROM access.qr_credentials WHERE user_id = $1', [userId]);
      const credential = rows[0];
      if (credential.status !== 'active') throw new AppError(403, `credential_${credential.status}`);
      const iat = Math.floor(now() / 1000);
      const exp = iat + ttlSeconds;
      const token = signToken({ v: 1, cid: credential.credential_id, sub: userId, name: name || null, jti: crypto.randomUUID(), iat, exp }, privateKey);
      await addEvent(db, 'QrIssued', userId, { credential_id: credential.credential_id, exp });
      return { token, expiresAt: new Date(exp * 1000).toISOString() };
    });
  }

  /** FR-10: checks a scanned token and records the outcome, granted or denied. */
  async function verify({ token, locationId, verifierId }) {
    if (typeof token !== 'string' || token.length === 0) throw new AppError(400, 'invalid_request');
    const loc = Number(locationId);
    if (!Number.isInteger(loc) || loc <= 0) throw new AppError(400, 'invalid_location');

    return withTransaction(pool, async (db) => {
      const location = (await db.query('SELECT location_id, name FROM access.access_locations WHERE location_id = $1', [loc])).rows[0];
      if (!location) throw new AppError(404, 'unknown_location');

      let payload = null;
      let reason = null;
      try {
        payload = verifyToken(token, publicKey, now());
      } catch (err) {
        if (!(err instanceof QrError)) throw err;
        reason = err.code;
        payload = err.payload || null;
      }

      const credential = payload ? (await db.query('SELECT credential_id, user_id, status FROM access.qr_credentials WHERE credential_id = $1', [payload.cid])).rows[0] : null;

      if (!reason) {
        if (!credential) {
          reason = 'credential_unknown';
        } else if (credential.status !== 'active') {
          reason = `credential_${credential.status}`;
        } else {
          const ent = (
            await db.query('SELECT (valid_until IS NULL OR valid_until >= CURRENT_DATE) AS current FROM access.entitlements WHERE user_id = $1 AND location_id = $2', [credential.user_id, loc])
          ).rows[0];
          if (!ent) reason = 'not_entitled';
          else if (!ent.current) reason = 'entitlement_expired';
          else {
            // Single use: the unique token id can be recorded only once, even with simultaneous scans.
            const used = await db.query('INSERT INTO access.used_tokens (jti) VALUES ($1) ON CONFLICT (jti) DO NOTHING', [payload.jti]);
            if (used.rowCount === 0) reason = 'token_already_used';
          }
        }
      }

      const result = reason ? 'denied' : 'granted';
      const userId = credential ? credential.user_id : null;
      await db.query('INSERT INTO access.access_events (event_id, credential_id, location_id, result, reason) VALUES ($1, $2, $3, $4, $5)', [
        crypto.randomUUID(),
        credential ? credential.credential_id : null,
        loc,
        result,
        reason,
      ]);
      await addEvent(db, result === 'granted' ? 'AccessGranted' : 'AccessDenied', userId, {
        credential_id: credential ? credential.credential_id : null,
        location_id: loc,
        reason,
        verifier: verifierId || null,
      });

      return result === 'granted' ? { result, name: payload.name || null, location: location.name } : { result, reason, location: location.name };
    });
  }

  /** FR-11: revoke a credential. Takes effect immediately, including for QR codes already on screen. */
  async function revokeCredential({ userId, actor }) {
    validateUuid(userId, 'invalid_user');
    return withTransaction(pool, async (db) => {
      const { rows } = await db.query("UPDATE access.qr_credentials SET status = 'revoked', revoked_at = now() WHERE user_id = $1 RETURNING credential_id", [userId]);
      if (rows.length === 0) throw new AppError(404, 'no_credential');
      await addEvent(db, 'CredentialRevoked', userId, { credential_id: rows[0].credential_id, actor: actor || null });
      return { credentialId: rows[0].credential_id, status: 'revoked' };
    });
  }

  async function setEntitlement({ userId, locationId, validUntil = null, actor }) {
    validateUuid(userId, 'invalid_user');
    const loc = Number(locationId);
    if (!Number.isInteger(loc) || loc <= 0) throw new AppError(400, 'invalid_location');
    if (validUntil !== null && validUntil !== undefined && (!DATE_RE.test(validUntil) || Number.isNaN(Date.parse(validUntil)))) {
      throw new AppError(400, 'invalid_date');
    }
    try {
      return await withTransaction(pool, async (db) => {
        await db.query(
          `INSERT INTO access.entitlements (user_id, location_id, valid_until) VALUES ($1, $2, $3)
           ON CONFLICT (user_id, location_id) DO UPDATE SET valid_until = EXCLUDED.valid_until`,
          [userId, loc, validUntil || null]
        );
        await addEvent(db, 'EntitlementSet', userId, { location_id: loc, valid_until: validUntil || null, actor: actor || null });
        return { userId, locationId: loc, validUntil: validUntil || null };
      });
    } catch (err) {
      if (err.code === '23503') throw new AppError(404, 'unknown_location'); // foreign key: no such location
      throw err;
    }
  }

  async function listLocations() {
    return (await pool.query('SELECT location_id, name, type FROM access.access_locations ORDER BY name')).rows;
  }

  async function listEvents({ limit = 20, offset = 0 } = {}) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    const { rows } = await pool.query(
      `SELECT e.event_id, e.result, e.reason, e.scanned_at, c.user_id, l.name AS location_name
         FROM access.access_events e
         LEFT JOIN access.qr_credentials c USING (credential_id)
         LEFT JOIN access.access_locations l USING (location_id)
        ORDER BY e.scanned_at DESC, e.event_id DESC
        LIMIT $1 OFFSET $2`,
      [lim, off]
    );
    return rows;
  }

  return { issueToken, verify, revokeCredential, setEntitlement, listLocations, listEvents };
}

function validateUuid(value, code) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new AppError(400, code);
}

module.exports = { createAccessService };
