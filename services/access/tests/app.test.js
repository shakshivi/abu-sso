'use strict';
const request = require('supertest');
const { makeTestAuth } = require('../../../libs/auth/testing');
const { createApp } = require('../src/app');
const { createAccessService } = require('../src/service');
const { makePool, newUser, makeKeys, locationId } = require('./helpers');

let pool, app, signToken, HOSTEL, LIBRARY;
beforeAll(async () => {
  pool = makePool();
  const keys = makeKeys();
  const t = await makeTestAuth();
  signToken = t.signToken;
  app = createApp({ auth: t.auth, accessService: createAccessService({ pool, privateKey: keys.privateKey, publicKey: keys.publicKey }) });
  HOSTEL = await locationId(pool, 'Hostel A');
  LIBRARY = await locationId(pool, 'Main Library');
});
afterAll(() => pool.end());

const as = async (sub, roles, name) => ({ Authorization: `Bearer ${await signToken({ sub, roles, name })}` });

describe('access control', () => {
  test('health is public; other routes need a token (401)', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).post('/access/qr-token')).status).toBe(401);
    expect((await request(app).post('/access/verify').send({})).status).toBe(401);
    expect((await request(app).get('/access/locations')).status).toBe(401);
  });

  test('/access/me still returns the signed-in user', async () => {
    const res = await request(app).get('/access/me').set(await as(newUser(), ['student']));
    expect(res.status).toBe(200);
  });

  test('roles are enforced: only holders get QR codes, only verifiers scan, only admins administer', async () => {
    const u = newUser();
    expect((await request(app).post('/access/qr-token').set(await as(u, ['admin']))).status).toBe(403);
    expect((await request(app).post('/access/qr-token').set(await as(u, ['verifier']))).status).toBe(403);
    expect((await request(app).post('/access/verify').set(await as(u, ['student'])).send({ token: 'x', locationId: HOSTEL })).status).toBe(403);
    expect((await request(app).post('/access/entitlements').set(await as(u, ['student'])).send({})).status).toBe(403);
    expect((await request(app).post(`/access/credentials/${u}/revoke`).set(await as(u, ['staff']))).status).toBe(403);
    expect((await request(app).get('/access/events').set(await as(u, ['verifier']))).status).toBe(403);
  });
});

describe('full journey (UC-03)', () => {
  test('admin entitles the student, student shows a QR, the gate grants entry once, a replay is denied', async () => {
    const student = newUser();
    const admin = await as(newUser(), ['admin']);
    const gate = await as(newUser(), ['verifier']);
    const me = await as(student, ['student'], 'Sample Student');

    const ent = await request(app).post('/access/entitlements').set(admin).send({ userId: student, locationId: HOSTEL });
    expect(ent.status).toBe(201);

    const qr = await request(app).post('/access/qr-token').set(me);
    expect(qr.status).toBe(200);
    expect(qr.body.token.startsWith('abu1.')).toBe(true);
    expect(qr.body.qrSvg.startsWith('<svg')).toBe(true);

    const scan = await request(app).post('/access/verify').set(gate).send({ token: qr.body.token, locationId: HOSTEL });
    expect(scan.status).toBe(200);
    expect(scan.body).toMatchObject({ result: 'granted', name: 'Sample Student', location: 'Hostel A' });

    const replay = await request(app).post('/access/verify').set(gate).send({ token: qr.body.token, locationId: HOSTEL });
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ result: 'denied', reason: 'token_already_used' });
  });

  test('a student without an entitlement is denied at the gate', async () => {
    const me = await as(newUser(), ['student']);
    const qr = await request(app).post('/access/qr-token').set(me);
    const scan = await request(app).post('/access/verify').set(await as(newUser(), ['verifier'])).send({ token: qr.body.token, locationId: LIBRARY });
    expect(scan.body).toEqual({ result: 'denied', reason: 'not_entitled', location: 'Main Library' });
  });

  test('revocation takes effect immediately: scan denied and no new QR can be issued', async () => {
    const student = newUser();
    const admin = await as(newUser(), ['admin']);
    const me = await as(student, ['student']);
    await request(app).post('/access/entitlements').set(admin).send({ userId: student, locationId: HOSTEL });
    const qr = await request(app).post('/access/qr-token').set(me);

    const revoke = await request(app).post(`/access/credentials/${student}/revoke`).set(admin);
    expect(revoke.status).toBe(200);

    const scan = await request(app).post('/access/verify').set(await as(newUser(), ['verifier'])).send({ token: qr.body.token, locationId: HOSTEL });
    expect(scan.body).toMatchObject({ result: 'denied', reason: 'credential_revoked' });
    const again = await request(app).post('/access/qr-token').set(me);
    expect(again.status).toBe(403);
    expect(again.body.error).toBe('credential_revoked');
  });

  test('the admin can read the access log', async () => {
    const res = await request(app).get('/access/events?limit=5').set(await as(newUser(), ['admin']));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.events)).toBe(true);
  });

  test('locations are visible to signed-in users', async () => {
    const res = await request(app).get('/access/locations').set(await as(newUser(), ['verifier']));
    expect(res.body.locations.map((l) => l.name)).toContain('Hostel A');
  });
});

describe('input handling', () => {
  test('verify rejects a missing token (400) and an unknown gate (404)', async () => {
    const gate = await as(newUser(), ['verifier']);
    expect((await request(app).post('/access/verify').set(gate).send({ locationId: HOSTEL })).status).toBe(400);
    expect((await request(app).post('/access/verify').set(gate).send({ token: 'abc', locationId: 987654 })).status).toBe(404);
  });

  test('entitlement validation errors are 400', async () => {
    const admin = await as(newUser(), ['admin']);
    expect((await request(app).post('/access/entitlements').set(admin).send({ userId: 'x', locationId: HOSTEL })).status).toBe(400);
    expect((await request(app).post('/access/entitlements').set(admin).send({ userId: newUser(), locationId: HOSTEL, validUntil: 'soon' })).status).toBe(400);
  });

  test('revoking someone with no credential is a 404', async () => {
    const res = await request(app).post(`/access/credentials/${newUser()}/revoke`).set(await as(newUser(), ['admin']));
    expect(res.status).toBe(404);
  });

  test('malformed JSON is a 400', async () => {
    const res = await request(app).post('/access/verify').set(await as(newUser(), ['verifier'])).set('Content-Type', 'application/json').send('{"token": ');
    expect(res.status).toBe(400);
  });

  test('internal errors do not leak details', async () => {
    const t = await makeTestAuth();
    const broken = createApp({ auth: t.auth, accessService: { listLocations: async () => { throw new Error('secret password in message'); } } });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(broken).get('/access/locations').set({ Authorization: `Bearer ${await t.signToken({ roles: ['student'], sub: newUser() })}` });
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('secret');
  });
});
