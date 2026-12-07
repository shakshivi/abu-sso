'use strict';
const crypto = require('crypto');
const { errorFromReply } = require('../messages');
const { formatTime } = require('./format');

/** Wallet page (UC-02): balance, top-up, payment and history. */
module.exports = function walletModule({ app, api, page, escapeHtml, csrfField, setFlash, requireLogin, requireRole, route }) {
  const holder = [requireLogin, requireRole('student', 'staff')];
  const newKey = () => crypto.randomUUID(); // one per form, created when the page is drawn

  app.get('/wallet', ...holder, route(async (req, res) => {
    const [balance, providers, history] = await Promise.all([
      api.call(req, 'wallet', '/wallet/balance'),
      api.call(req, 'wallet', '/wallet/providers'),
      api.call(req, 'wallet', '/wallet/transactions?limit=10'),
    ]);
    if (balance.status !== 200) {
      return res.send(page(req, 'My wallet', `<p class="flash flash-error">${escapeHtml(errorFromReply(balance))}</p>`));
    }
    const options = ((providers.body && providers.body.providers) || [])
      .map((p) => `<option value="${escapeHtml(p.provider_id)}">${escapeHtml(p.name)}</option>`)
      .join('');
    const rows = ((history.body && history.body.transactions) || [])
      .map(
        (t) =>
          `<tr><td>${escapeHtml(formatTime(t.created_at))}</td><td>${escapeHtml(t.type)}</td><td>${escapeHtml(t.provider_name || '-')}</td><td>${escapeHtml(t.amount)}</td></tr>`
      )
      .join('');
    res.send(
      page(
        req,
        'My wallet',
        `<div class="card"><p class="muted">Balance</p><p style="font-size:1.8rem;margin:0"><strong>${escapeHtml(balance.body.balance)}</strong></p>
<p class="muted">Status: ${escapeHtml(balance.body.status)}</p></div>
<div class="card"><h2>Top up (simulated)</h2>
<form method="post" action="/wallet/topup">${csrfField(req)}<input type="hidden" name="key" value="${newKey()}">
<label for="topup-amount">Amount</label><input id="topup-amount" name="amount" inputmode="decimal" required maxlength="20" placeholder="e.g. 2000">
<p><button type="submit">Top up</button></p></form></div>
<div class="card"><h2>Pay for a campus service</h2>
<form method="post" action="/wallet/pay">${csrfField(req)}<input type="hidden" name="key" value="${newKey()}">
<label for="pay-provider">Service</label><select id="pay-provider" name="providerId" required>${options}</select>
<label for="pay-amount">Amount</label><input id="pay-amount" name="amount" inputmode="decimal" required maxlength="20" placeholder="e.g. 150.50">
<p><button type="submit">Pay</button></p></form></div>
<h2>Recent activity</h2>
<table><thead><tr><th>Time (UTC)</th><th>Type</th><th>Service</th><th>Amount</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No activity yet.</td></tr>'}</tbody></table>`
      )
    );
  }));

  const text = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
  const invalid = (req, res) => {
    setFlash(req, 'error', 'Please check the form and try again.');
    return res.redirect('/wallet');
  };

  app.post('/wallet/topup', ...holder, route(async (req, res) => {
    const amount = text(req.body.amount, 20);
    const key = text(req.body.key, 64);
    if (!amount || !key) return invalid(req, res);
    const r = await api.call(req, 'wallet', '/wallet/topups', { method: 'POST', body: { amount }, headers: { 'Idempotency-Key': key } });
    if (r.status === 201) setFlash(req, 'ok', `Top-up of ${amount} successful. New balance: ${r.body.balance}`);
    else if (r.status === 200) setFlash(req, 'ok', `This top-up was already processed (no second charge). Balance: ${r.body.balance}`);
    else setFlash(req, 'error', errorFromReply(r));
    return res.redirect('/wallet');
  }));

  app.post('/wallet/pay', ...holder, route(async (req, res) => {
    const amount = text(req.body.amount, 20);
    const key = text(req.body.key, 64);
    const providerId = text(req.body.providerId, 64);
    if (!amount || !key || !providerId) return invalid(req, res);
    const r = await api.call(req, 'wallet', '/wallet/payments', { method: 'POST', body: { providerId, amount }, headers: { 'Idempotency-Key': key } });
    if (r.status === 201) setFlash(req, 'ok', `Payment of ${amount} successful. New balance: ${r.body.balance}`);
    else if (r.status === 200) setFlash(req, 'ok', `This payment was already processed (no second charge). Balance: ${r.body.balance}`);
    else setFlash(req, 'error', errorFromReply(r));
    return res.redirect('/wallet');
  }));
};
