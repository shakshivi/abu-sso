'use strict';
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const { AppError } = require('./errors');

/** Builds the access (QR) service. Auth and the access logic are injected so tests can supply their own. */
function createApp({ auth, accessService }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(rateLimit({ windowMs: 60 * 1000, limit: 300 }));

  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
  const holder = [auth.authenticate, auth.requireRole('student', 'staff')]; // people who carry a digital ID
  const verifier = [auth.authenticate, auth.requireRole('verifier')]; // gate operators only
  const admin = [auth.authenticate, auth.requireRole('admin')];

  app.get('/health', (req, res) => res.json({ service: 'access', status: 'ok' }));
  app.get('/access/me', auth.authenticate, (req, res) => res.json({ user: req.user }));

  app.get('/access/locations', auth.authenticate, wrap(async (req, res) => {
    res.json({ locations: await accessService.listLocations() });
  }));

  app.post('/access/qr-token', ...holder, wrap(async (req, res) => {
    const { token, expiresAt } = await accessService.issueToken({ userId: req.user.id, name: req.user.name });
    const qrSvg = await QRCode.toString(token, { type: 'svg', margin: 1 });
    res.json({ token, expiresAt, qrSvg });
  }));

  app.post('/access/verify', ...verifier, wrap(async (req, res) => {
    const body = req.body || {};
    res.json(await accessService.verify({ token: body.token, locationId: body.locationId, verifierId: req.user.id }));
  }));

  app.post('/access/entitlements', ...admin, wrap(async (req, res) => {
    const body = req.body || {};
    const result = await accessService.setEntitlement({ userId: body.userId, locationId: body.locationId, validUntil: body.validUntil, actor: req.user.id });
    res.status(201).json(result);
  }));

  app.post('/access/credentials/:userId/revoke', ...admin, wrap(async (req, res) => {
    res.json(await accessService.revokeCredential({ userId: req.params.userId, actor: req.user.id }));
  }));

  app.get('/access/events', ...admin, wrap(async (req, res) => {
    res.json({ events: await accessService.listEvents({ limit: req.query.limit, offset: req.query.offset }) });
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error('access error:', err); // details stay in the server log, never in the response
    return res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

module.exports = { createApp };
