'use strict';
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

/** Builds the audit service. Auth is injected so tests can use their own keys. */
function createApp({ auth }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(rateLimit({ windowMs: 60 * 1000, limit: 120 }));

  app.get('/health', (req, res) => res.json({ service: 'audit', status: 'ok' }));

  // Example protected route: any signed-in user.
  app.get('/audit/me', auth.authenticate, (req, res) => res.json({ user: req.user }));

  // Audit logs are for administrators only (least privilege).
  app.get('/audit/logs', auth.authenticate, auth.requireRole('admin'), (req, res) => res.json({ logs: [] }));

  return app;
}

module.exports = { createApp };
