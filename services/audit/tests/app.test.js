'use strict';
const request = require('supertest');
const { makeTestAuth } = require('../../../libs/auth/testing');
const { createApp } = require('../src/app');
const { createAuditService } = require('../src/service');
const { makePool, newUser, envelope } = require('./helpers');

let pool, app, signToken, svc;
beforeAll(async () => {
  pool = makePool();
  const t = await makeTestAuth();
  signToken = t.signToken;
  svc = createAuditService({ pool });
  app = createApp({ auth: t.auth, auditService: svc });
});
afterAll(() => pool.end());

const as = async (roles, sub = newUser()) => ({ Authorization: `Bearer ${await signToken({ sub, roles })}` });

describe('audit API', () => {
  test('health is public', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
  });

  test('/audit/me returns the signed-in user', async () => {
    const res = await request(app).get('/audit/me').set(await as(['student']));
    expect(res.status).toBe(200);
    expect(res.body.user.roles).toEqual(['student']);
  });

  test('the log needs a token (401)', async () => {
    expect((await request(app).get('/audit/logs')).status).toBe(401);
  });

  test('only administrators can read the log: students, staff and gate operators get 403', async () => {
    for (const role of ['student', 'staff', 'verifier']) {
      expect((await request(app).get('/audit/logs').set(await as([role]))).status).toBe(403);
    }
  });

  test('an administrator reads the log and can filter it', async () => {
    const u = newUser();
    await svc.record(envelope({ userId: u, type: 'CredentialRevoked', source: 'access' }));
    await svc.record(envelope({ userId: u, type: 'PaymentCompleted' }));
    const all = await request(app).get(`/audit/logs?userId=${u}`).set(await as(['admin']));
    expect(all.status).toBe(200);
    expect(all.body.logs).toHaveLength(2);
    const one = await request(app).get(`/audit/logs?userId=${u}&eventType=CredentialRevoked`).set(await as(['admin']));
    expect(one.body.logs.map((l) => l.event_type)).toEqual(['CredentialRevoked']);
  });

  test('bad filters are a 400', async () => {
    const res = await request(app).get('/audit/logs?userId=nope').set(await as(['admin']));
    expect(res.status).toBe(400);
  });

  test('there is no way to change the log through the API', async () => {
    const h = await as(['admin']);
    const attempts = [
      request(app).post('/audit/logs').set(h),
      request(app).put('/audit/logs').set(h),
      request(app).patch('/audit/logs').set(h),
      request(app).delete('/audit/logs').set(h),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status).toBe(404);
  });

  test('internal errors do not leak details', async () => {
    const t = await makeTestAuth();
    const broken = createApp({ auth: t.auth, auditService: { list: async () => { throw new Error('secret db password'); } } });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(broken).get('/audit/logs').set({ Authorization: `Bearer ${await t.signToken({ roles: ['admin'], sub: newUser() })}` });
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('secret');
  });
});
