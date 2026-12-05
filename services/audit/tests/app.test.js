'use strict';
const request = require('supertest');
const { makeTestAuth } = require('../../../libs/auth/testing');
const { createApp } = require('../src/app');

describe('audit service', () => {
  let app, signToken;
  beforeAll(async () => {
    const t = await makeTestAuth();
    signToken = t.signToken;
    app = createApp({ auth: t.auth });
  });

  test('GET /health is public', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.service).toBe('audit');
  });

  test('GET /audit/me rejects requests without a token', async () => {
    const res = await request(app).get('/audit/me');
    expect(res.status).toBe(401);
  });

  test('GET /audit/me returns the signed-in user', async () => {
    const token = await signToken({ roles: ['student'] });
    const res = await request(app).get('/audit/me').set('Authorization', 'Bearer ' + token);
    expect(res.status).toBe(200);
    expect(res.body.user.roles).toEqual(['student']);
  });

  test('GET /audit/logs forbids non-admins (403)', async () => {
    const token = await signToken({ roles: ['student'] });
    const res = await request(app).get('/audit/logs').set('Authorization', 'Bearer ' + token);
    expect(res.status).toBe(403);
  });

  test('GET /audit/logs allows admins', async () => {
    const token = await signToken({ roles: ['admin'] });
    const res = await request(app).get('/audit/logs').set('Authorization', 'Bearer ' + token);
    expect(res.status).toBe(200);
  });

});
