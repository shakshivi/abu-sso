'use strict';
const { createAccessService } = require('../src/service');
const { signToken } = require('../src/qr');
const { makePool, newUser, makeKeys, locationId, events, outbox } = require('./helpers');

let pool, keys, clock, svc, HOSTEL, LIBRARY;
const ADMIN = 'admin-actor';

beforeAll(async () => {
  pool = makePool();
  keys = makeKeys();
  HOSTEL = await locationId(pool, 'Hostel A');
  LIBRARY = await locationId(pool, 'Main Library');
});
beforeEach(() => {
  clock = Date.now();
  svc = createAccessService({ pool, privateKey: keys.privateKey, publicKey: keys.publicKey, now: () => clock, ttlSeconds: 60 });
});
afterAll(() => pool.end());

async function entitled(userId, loc = HOSTEL, validUntil = null) {
  await svc.setEntitlement({ userId, locationId: loc, validUntil });
}
async function ready(loc = HOSTEL) {
  const userId = newUser();
  await entitled(userId, loc);
  const { token } = await svc.issueToken({ userId, name: 'Sample Student' });
  return { userId, token };
}

describe('issuing a QR token (FR-09)', () => {
  test('issues a signed token that expires in 60 seconds, and creates the credential on first use', async () => {
    const userId = newUser();
    const r = await svc.issueToken({ userId, name: 'Sample Student' });
    expect(r.token.startsWith('abu1.')).toBe(true);
    expect(new Date(r.expiresAt).getTime() - clock).toBeLessThanOrEqual(60_000);
    expect(new Date(r.expiresAt).getTime() - clock).toBeGreaterThan(55_000);
    const c = await pool.query('SELECT status FROM access.qr_credentials WHERE user_id = $1', [userId]);
    expect(c.rows).toEqual([{ status: 'active' }]);
  });

  test('every token is different, but the user keeps one credential', async () => {
    const userId = newUser();
    const a = await svc.issueToken({ userId });
    const b = await svc.issueToken({ userId });
    expect(a.token).not.toBe(b.token);
    const c = await pool.query('SELECT count(*)::int AS n FROM access.qr_credentials WHERE user_id = $1', [userId]);
    expect(c.rows[0].n).toBe(1);
  });

  test('a revoked credential cannot get a new token (403)', async () => {
    const userId = newUser();
    await svc.issueToken({ userId });
    await svc.revokeCredential({ userId, actor: ADMIN });
    await expect(svc.issueToken({ userId })).rejects.toMatchObject({ status: 403, code: 'credential_revoked' });
  });

  test('issuing is audited', async () => {
    const userId = newUser();
    await svc.issueToken({ userId });
    expect((await outbox(pool, userId)).map((e) => e.event_type)).toEqual(['QrIssued']);
  });
});

describe('verifying at the gate (FR-10)', () => {
  test('grants entry to an entitled student with a valid token, shows the name, and records it', async () => {
    const { userId, token } = await ready();
    const r = await svc.verify({ token, locationId: HOSTEL, verifierId: 'gate-1' });
    expect(r).toMatchObject({ result: 'granted', name: 'Sample Student', location: 'Hostel A' });
    expect(await events(pool, userId)).toEqual([{ result: 'granted', reason: null }]);
    expect((await outbox(pool, userId)).map((e) => e.event_type)).toContain('AccessGranted');
  });

  test('denies and records a tampered token without revealing who it claimed to be', async () => {
    const { token } = await ready();
    const [p, body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), name: 'Hacker' })).toString('base64url');
    const r = await svc.verify({ token: `${p}.${forged}.${sig}`, locationId: HOSTEL });
    expect(r).toEqual({ result: 'denied', reason: 'invalid_token', location: 'Hostel A' });
    const n = await pool.query("SELECT count(*)::int AS n FROM access.access_events WHERE result = 'denied' AND reason = 'invalid_token' AND credential_id IS NULL");
    expect(n.rows[0].n).toBeGreaterThan(0);
  });

  test('denies a token signed with someone else\'s key', async () => {
    const other = makeKeys();
    const userId = newUser();
    await entitled(userId);
    const forged = createAccessService({ pool, privateKey: other.privateKey, publicKey: other.publicKey, now: () => clock });
    const { token } = await forged.issueToken({ userId });
    expect((await svc.verify({ token, locationId: HOSTEL })).reason).toBe('invalid_token');
  });

  test('denies an expired token (after 60 seconds) and records it against the credential', async () => {
    const { userId, token } = await ready();
    clock += 61_000;
    const r = await svc.verify({ token, locationId: HOSTEL });
    expect(r).toMatchObject({ result: 'denied', reason: 'expired' });
    expect(await events(pool, userId)).toEqual([{ result: 'denied', reason: 'expired' }]);
  });

  test('a token works only once: a replayed scan is denied', async () => {
    const { token } = await ready();
    expect((await svc.verify({ token, locationId: HOSTEL })).result).toBe('granted');
    expect(await svc.verify({ token, locationId: HOSTEL })).toMatchObject({ result: 'denied', reason: 'token_already_used' });
  });

  test('two simultaneous scans of the same token: exactly one is granted', async () => {
    const { token } = await ready();
    const results = await Promise.all([1, 2, 3, 4].map(() => svc.verify({ token, locationId: HOSTEL })));
    expect(results.filter((r) => r.result === 'granted')).toHaveLength(1);
    expect(results.filter((r) => r.reason === 'token_already_used')).toHaveLength(3);
  });

  test('denies a student who is not entitled to that location', async () => {
    const { token } = await ready(HOSTEL);
    expect(await svc.verify({ token, locationId: LIBRARY })).toMatchObject({ result: 'denied', reason: 'not_entitled' });
  });

  test('a denied scan does not use up the token', async () => {
    const { userId, token } = await ready(HOSTEL);
    expect((await svc.verify({ token, locationId: LIBRARY })).result).toBe('denied');
    expect((await svc.verify({ token, locationId: HOSTEL })).result).toBe('granted');
    expect((await events(pool, userId)).map((e) => e.result)).toEqual(['denied', 'granted']);
  });

  test('denies an expired entitlement', async () => {
    const userId = newUser();
    await entitled(userId, HOSTEL, '2020-01-01');
    const { token } = await svc.issueToken({ userId });
    expect(await svc.verify({ token, locationId: HOSTEL })).toMatchObject({ result: 'denied', reason: 'entitlement_expired' });
  });

  test('accepts an entitlement that is still valid', async () => {
    const userId = newUser();
    await entitled(userId, HOSTEL, '2999-12-31');
    const { token } = await svc.issueToken({ userId });
    expect((await svc.verify({ token, locationId: HOSTEL })).result).toBe('granted');
  });

  test('denies a credential that was revoked after the token was issued (FR-11)', async () => {
    const { userId, token } = await ready();
    await svc.revokeCredential({ userId, actor: ADMIN });
    expect(await svc.verify({ token, locationId: HOSTEL })).toMatchObject({ result: 'denied', reason: 'credential_revoked' });
    expect((await outbox(pool, userId)).map((e) => e.event_type)).toContain('CredentialRevoked');
  });

  test('a validly signed token for a credential that does not exist is denied', async () => {
    const token = signToken(
      { v: 1, cid: '44444444-4444-4444-8444-444444444444', sub: newUser(), jti: '55555555-5555-4555-8555-555555555555', iat: clock / 1000, exp: clock / 1000 + 60 },
      keys.privateKey
    );
    expect(await svc.verify({ token, locationId: HOSTEL })).toMatchObject({ result: 'denied', reason: 'credential_unknown' });
  });

  test('rejects a request with no token or a bad location, and does not guess', async () => {
    await expect(svc.verify({ token: '', locationId: HOSTEL })).rejects.toMatchObject({ status: 400 });
    await expect(svc.verify({ token: 'x', locationId: 'abc' })).rejects.toMatchObject({ status: 400 });
    await expect(svc.verify({ token: 'x', locationId: 999999 })).rejects.toMatchObject({ status: 404, code: 'unknown_location' });
  });

  test('the denial reason never exposes the student name', async () => {
    const { token } = await ready(HOSTEL);
    const r = await svc.verify({ token, locationId: LIBRARY });
    expect(r.name).toBeUndefined();
  });
});

describe('administration', () => {
  test('revoking an unknown user is a 404', async () => {
    await expect(svc.revokeCredential({ userId: newUser(), actor: ADMIN })).rejects.toMatchObject({ status: 404, code: 'no_credential' });
  });

  test('entitlement input is validated', async () => {
    await expect(svc.setEntitlement({ userId: 'nope', locationId: HOSTEL })).rejects.toMatchObject({ status: 400 });
    await expect(svc.setEntitlement({ userId: newUser(), locationId: HOSTEL, validUntil: '31/12/2026' })).rejects.toMatchObject({ status: 400 });
    await expect(svc.setEntitlement({ userId: newUser(), locationId: 999999 })).rejects.toMatchObject({ status: 404, code: 'unknown_location' });
  });

  test('setting an entitlement again updates it instead of duplicating', async () => {
    const userId = newUser();
    await entitled(userId, HOSTEL, '2020-01-01');
    await entitled(userId, HOSTEL, '2999-01-01');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM access.entitlements WHERE user_id = $1', [userId]);
    expect(rows[0].n).toBe(1);
  });

  test('lists locations and recent access events (newest first)', async () => {
    const { token } = await ready();
    await svc.verify({ token, locationId: HOSTEL });
    expect((await svc.listLocations()).map((l) => l.name)).toEqual(expect.arrayContaining(['Hostel A', 'Main Library']));
    const ev = await svc.listEvents({ limit: 5 });
    expect(ev.length).toBeGreaterThan(0);
    expect(ev[0]).toHaveProperty('result');
    expect(ev[0]).toHaveProperty('location_name');
  });
});
