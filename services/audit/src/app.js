'use strict';
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { AppError } = require('./errors');

/** Builds the audit service. Auth and the audit logic are injected so tests can supply their own. */
function createApp({ auth, auditService }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(rateLimit({ windowMs: 60 * 1000, limit: 120 }));

  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

  app.get('/health', (req, res) => res.json({ service: 'audit', status: 'ok' }));
  app.get('/audit/me', auth.authenticate, (req, res) => res.json({ user: req.user }));

  // Read-only and administrators only (least privilege). There is deliberately no route that changes the log.
  app.get('/audit/logs', auth.authenticate, auth.requireRole('admin'), wrap(async (req, res) => {
    const logs = await auditService.list({
      userId: req.query.userId,
      eventType: req.query.eventType,
      source: req.query.source,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    res.json({ logs });
  }));

  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error('audit error:', err); // details stay in the server log, never in the response
    return res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

module.exports = { createApp };
