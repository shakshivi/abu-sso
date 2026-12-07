'use strict';
const { errorText, errorFromReply } = require('../messages');

/** "My digital ID" page (UC-03): shows a QR code that refreshes before it expires. */
module.exports = function idModule({ app, api, page, escapeHtml, csrfToken, requireLogin, requireRole, jsonGuard, route }) {
  const holder = [requireLogin, requireRole('student', 'staff')];

  app.get('/id', ...holder, (req, res) => {
    const user = req.session.user;
    res.send(
      page(
        req,
        'My digital ID',
        `<div class="card" id="id-card" data-csrf="${csrfToken(req)}">
<p><strong>${escapeHtml(user.name || user.username)}</strong></p>
<p class="muted">User id (give this to an administrator to be granted access to a gate): <code>${escapeHtml(user.id)}</code></p>
<img id="qr-image" alt="Your QR code" hidden>
<p id="qr-status" role="status">Loading...</p>
<label for="token-box">QR text (for the mock gate: copy and paste it there)</label>
<textarea id="token-box" rows="4" readonly></textarea>
<p><button type="button" id="refresh-btn">Get a new code now</button></p>
</div>
<script src="/static/digital-id.js"></script>`
      )
    );
  });

  // POST because every call creates a new single-use token and an audit event.
  app.post('/id/qr', jsonGuard('student', 'staff'), route(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const r = await api.call(req, 'access', '/access/qr-token', { method: 'POST' });
    if (r.status !== 200) {
      const code = r.status >= 500 ? 'service_unavailable' : (r.body && r.body.error) || 'invalid_request';
      return res.status(r.status).json({ error: code, message: code === 'service_unavailable' ? errorFromReply(r) : errorText(code) });
    }
    return res.json({ token: r.body.token, expiresAt: r.body.expiresAt, qrSvg: r.body.qrSvg });
  }, { json: true }));
};
