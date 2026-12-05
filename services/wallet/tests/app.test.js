'use strict';
const request = require('supertest');
const { makeTestAuth } = require('../../../libs/auth/testing');
const { createApp } = require('../src/app');

describe('wallet service', () => {
  let app, signToken;
  beforeAll(async () => {
    const t = await makeTestAuth();
    signToken = t.signToken;
    app = createApp({ auth: t.auth });
  });

  test('GET /health is public', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.service).toBe('wallet');
  });

  test('GET /wallet/me rejects requests without a token', async () => {
    const res = await request(app).get('/wallet/me');
    expect(res.status).toBe(401);
  });

  test('GET /wallet/me returns the signed-in user', async () => {
    const token = await signToken({ roles: ['student'] });
    const res = await request(app).get('/wallet/me').set('Authorization', 'Bearer ' + token);
    expect(res.status).toBe(200);
    expect(res.body.user.roles).toEqual(['student']);
  });

});
