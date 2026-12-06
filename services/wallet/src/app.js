'use strict';
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { AppError } = require('./errors');

/** Builds the wallet service. Auth and the wallet logic are injected so tests can supply their own. */
function createApp({ auth, walletService }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10kb' }));
  app.use(rateLimit({ windowMs: 60 * 1000, limit: 120 }));

  // Wallet holders are students and staff. Administrators get no wallet access (least privilege).
  const holder = [auth.authenticate, auth.requireRole('student', 'staff')];
  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
  const status = (result) => (result.replayed ? 200 : 201);

  app.get('/health', (req, res) => res.json({ service: 'wallet', status: 'ok' }));
  app.get('/wallet/me', auth.authenticate, (req, res) => res.json({ user: req.user }));

  app.get('/wallet/balance', ...holder, wrap(async (req, res) => {
    const w = await walletService.getWallet(req.user.id);
    res.json({ balance: w.balance, status: w.status });
  }));

  app.get('/wallet/providers', ...holder, wrap(async (req, res) => {
    res.json({ providers: await walletService.listProviders() });
  }));

  app.get('/wallet/transactions', ...holder, wrap(async (req, res) => {
    const transactions = await walletService.history({ userId: req.user.id, limit: req.query.limit, offset: req.query.offset });
    res.json({ transactions });
  }));

  app.post('/wallet/topups', ...holder, wrap(async (req, res) => {
    const result = await walletService.topUp({ userId: req.user.id, amount: (req.body || {}).amount, key: req.get('Idempotency-Key') });
    res.status(status(result)).json({ transaction: result.transaction, balance: result.balance });
  }));

  app.post('/wallet/payments', ...holder, wrap(async (req, res) => {
    const body = req.body || {};
    const result = await walletService.pay({ userId: req.user.id, providerId: body.providerId, amount: body.amount, key: req.get('Idempotency-Key') });
    res.status(status(result)).json({ transaction: result.transaction, balance: result.balance });
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error('wallet error:', err); // details stay in the server log, never in the response
    return res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

module.exports = { createApp };
