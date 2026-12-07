'use strict';
const { AppError, InvalidEventError } = require('./errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPE_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const SOURCES = new Set(['wallet', 'access']);

function createAuditService({ pool }) {
  /**
   * Stores one event (FR-12). Keyed by the event id, so a duplicate delivery changes nothing.
   * The audit log is append-only: the database refuses updates, deletes and truncation.
   */
  async function record(envelope) {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new InvalidEventError('not an object');
    const { eventId, type, userId = null, payload = {}, source, occurredAt } = envelope;
    if (typeof eventId !== 'string' || !UUID_RE.test(eventId)) throw new InvalidEventError('bad event id');
    if (typeof type !== 'string' || type.length === 0 || type.length > 64 || !TYPE_RE.test(type)) throw new InvalidEventError('bad type');
    if (!SOURCES.has(source)) throw new InvalidEventError('unknown source');
    if (userId !== null && (typeof userId !== 'string' || !UUID_RE.test(userId))) throw new InvalidEventError('bad user id');
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new InvalidEventError('bad payload');
    const when = Date.parse(occurredAt);
    const createdAt = Number.isNaN(when) ? new Date() : new Date(when);

    const result = await pool.query(
      `INSERT INTO audit.audit_log (log_id, user_id, event_type, details, source_service, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (log_id) DO NOTHING`,
      [eventId, userId, type, JSON.stringify(payload), source, createdAt]
    );
    return { stored: result.rowCount === 1 };
  }

  async function list({ userId, eventType, source, limit = 20, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (userId !== undefined && userId !== '') {
      if (typeof userId !== 'string' || !UUID_RE.test(userId)) throw new AppError(400, 'invalid_user');
      params.push(userId);
      where.push(`user_id = $${params.length}`);
    }
    if (eventType !== undefined && eventType !== '') {
      if (typeof eventType !== 'string' || eventType.length > 64 || !TYPE_RE.test(eventType)) throw new AppError(400, 'invalid_event_type');
      params.push(eventType);
      where.push(`event_type = $${params.length}`);
    }
    if (source !== undefined && source !== '') {
      if (!SOURCES.has(source)) throw new AppError(400, 'invalid_source');
      params.push(source);
      where.push(`source_service = $${params.length}`);
    }
    const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    params.push(lim, off);
    const { rows } = await pool.query(
      `SELECT log_id, user_id, event_type, details, source_service, created_at FROM audit.audit_log
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY created_at DESC, log_id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    return rows;
  }

  return { record, list };
}

module.exports = { createAuditService };
