'use strict';
const express = require('express');
const request = require('supertest');
const { makeTestAuth } = require('./testing');

async function buildApp() {
  const t = await makeTestAuth();
  const app = express();
  app.get('/me', t.auth.authenticate, (req, res) => res.json(req.user));
  app.get('/admin', t.auth.authenticate, t.auth.requireRole('admin'), (req, res) => res.json({ ok: true }));
  return { app, ...t };
}

describe('authenticate', () => {
  test('rejects a request with no token (401)', async () => {
    const { app } = await buildApp();
    const res = await request(app).get('/me');
    expect(res.status).toBe(401);
  });

  test('accepts a valid token and exposes user and roles', async () => {
    const { app, signToken } = await buildApp();
    const token = await signToken({ roles: ['student'] });
    const res = await request(app).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 'user-123', username: 'tester', roles: ['student'] });
  });

  test('rejects an expired token (401)', async () => {
    const { app, signToken } = await buildApp();
    const token = await signToken({ roles: ['student'], expiresIn: '-1m' });
    const res = await request(app).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  test('rejects a token from the wrong issuer (401)', async () => {
    const { app, signToken } = await buildApp();
    const token = await signToken({ issuer: 'http://evil.example/realms/x' });
    const res = await request(app).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  test('rejects a token signed with a different key (401)', async () => {
    const { app, signToken, generateKeyPair } = await buildApp();
    const other = await generateKeyPair('RS256');
    const token = await signToken({ key: other.privateKey });
    const res = await request(app).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  test('rejects a malformed authorization header (401)', async () => {
    const { app } = await buildApp();
    const res = await request(app).get('/me').set('Authorization', 'Token abc');
    expect(res.status).toBe(401);
  });
});

describe('requireRole', () => {
  test('allows a user with the required role', async () => {
    const { app, signToken } = await buildApp();
    const token = await signToken({ roles: ['admin'] });
    const res = await request(app).get('/admin').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
  });

  test('forbids a user without the required role (403)', async () => {
    const { app, signToken } = await buildApp();
    const token = await signToken({ roles: ['student'] });
    const res = await request(app).get('/admin').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });
});
