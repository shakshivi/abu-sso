'use strict';
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

/** Builds the access service. Auth is injected so tests can use their own keys. */
function createApp({ auth }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(rateLimit({ windowMs: 60 * 1000, limit: 120 }));

  app.get('/health', (req, res) => res.json({ service: 'access', status: 'ok' }));

  // Example protected route: any signed-in user.
  app.get('/access/me', auth.authenticate, (req, res) => res.json({ user: req.user }));

  return app;
}

module.exports = { createApp };
