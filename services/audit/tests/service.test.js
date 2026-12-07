'use strict';
const { createAuditService } = require('../src/service');
const { makePool, newUser, envelope } = require('./helpers');

let pool, svc;
beforeAll(() => {
  pool = makePool();
  svc = createAuditService({ pool });
});
afterAll(() => pool.end());

describe('recording events (FR-12)', () => {
  test('stores an event with its source, type, user, details and original time', async () => {
    const e = envelope({ occurredAt: '2026-12-01T10:00:00.000Z', payload: { amount: '5.00', provider_id: 'p1' } });
    expect(await svc.record(e)).toEqual({ stored: true });
    const { rows } = await pool.query('SELECT * FROM audit.audit_log WHERE log_id = $1', [e.eventId]);
    expect(rows[0]).toMatchObject({ user_id: e.userId, event_type: 'PaymentCompleted', source_service: 'wallet', details: { amount: '5.00', provider_id: 'p1' } });
    expect(rows[0].created_at.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  test('is idempotent: delivering the same event twice stores it once', async () => {
    const e = envelope();
    expect((await svc.record(e)).stored).toBe(true);
    expect((await svc.record(e)).stored).toBe(false);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM audit.audit_log WHERE log_id = $1', [e.eventId]);
    expect(rows[0].n).toBe(1);
  });

  test('accepts events that have no user (for example a scan of an invalid QR)', async () => {
    const e = envelope({ userId: null, source: 'access', type: 'AccessDenied' });
    expect((await svc.record(e)).stored).toBe(true);
  });

  test.each([
    ['missing event id', { eventId: undefined }],
    ['bad event id', { eventId: 'nope' }],
    ['missing type', { type: '' }],
    ['type with unsafe characters', { type: "x'; DROP TABLE" }],
    ['unknown source', { source: 'hacker' }],
    ['bad user id', { userId: 'nope' }],
    ['payload that is not an object', { payload: 'text' }],
  ])('rejects an invalid event: %s', async (_name, over) => {
    await expect(svc.record(envelope(over))).rejects.toMatchObject({ code: 'INVALID_EVENT' });
  });

  test('rejects something that is not an object at all', async () => {
    await expect(svc.record(null)).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    await expect(svc.record('x')).rejects.toMatchObject({ code: 'INVALID_EVENT' });
  });
});

describe('the audit log cannot be changed (threat T7)', () => {
  test('updating a record is refused by the database', async () => {
    const e = envelope();
    await svc.record(e);
    await expect(pool.query("UPDATE audit.audit_log SET event_type = 'Forged' WHERE log_id = $1", [e.eventId])).rejects.toThrow('append-only');
  });

  test('deleting a record is refused by the database', async () => {
    const e = envelope();
    await svc.record(e);
    await expect(pool.query('DELETE FROM audit.audit_log WHERE log_id = $1', [e.eventId])).rejects.toThrow('append-only');
  });

  test('truncating the log is refused by the database', async () => {
    await expect(pool.query('TRUNCATE audit.audit_log')).rejects.toThrow('append-only');
  });
});

describe('reading the log', () => {
  test('lists newest first and filters by user, type and source', async () => {
    const u = newUser();
    await svc.record(envelope({ userId: u, type: 'TopUpCompleted', occurredAt: '2026-12-02T10:00:00.000Z' }));
    await svc.record(envelope({ userId: u, type: 'PaymentCompleted', occurredAt: '2026-12-03T10:00:00.000Z' }));
    await svc.record(envelope({ userId: u, type: 'AccessGranted', source: 'access', occurredAt: '2026-12-04T10:00:00.000Z' }));

    expect((await svc.list({ userId: u })).map((r) => r.event_type)).toEqual(['AccessGranted', 'PaymentCompleted', 'TopUpCompleted']);
    expect((await svc.list({ userId: u, eventType: 'PaymentCompleted' })).map((r) => r.event_type)).toEqual(['PaymentCompleted']);
    expect((await svc.list({ userId: u, source: 'access' })).map((r) => r.event_type)).toEqual(['AccessGranted']);
  });

  test('limit and offset are applied and clamped', async () => {
    const u = newUser();
    for (let i = 0; i < 4; i++) await svc.record(envelope({ userId: u }));
    expect(await svc.list({ userId: u, limit: 2 })).toHaveLength(2);
    expect(await svc.list({ userId: u, limit: 2, offset: 3 })).toHaveLength(1);
    expect(await svc.list({ userId: u, limit: 100000 })).toHaveLength(4);
    expect((await svc.list({ userId: u, limit: -1 })).length).toBeGreaterThan(0);
  });

  test('rejects malformed filters (400) instead of passing them to the database', async () => {
    await expect(svc.list({ userId: 'nope' })).rejects.toMatchObject({ status: 400 });
    await expect(svc.list({ eventType: "x'; --" })).rejects.toMatchObject({ status: 400 });
    await expect(svc.list({ source: 'hacker' })).rejects.toMatchObject({ status: 400 });
  });
});
