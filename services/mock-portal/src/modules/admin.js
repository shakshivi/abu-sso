'use strict';
const { errorFromReply } = require('../messages');
const { formatTime, UUID_RE } = require('./format');

/** Administrator console: grant or revoke gate access and see recent scans and audit events. */
module.exports = function adminModule({ app, api, page, escapeHtml, csrfField, setFlash, requireLogin, requireRole, route }) {
  const admin = [requireLogin, requireRole('admin')];
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  app.get('/admin', ...admin, route(async (req, res) => {
    const [locations, events, logs] = await Promise.all([
      api.call(req, 'access', '/access/locations'),
      api.call(req, 'access', '/access/events?limit=10'),
      api.call(req, 'audit', '/audit/logs?limit=10'),
    ]);
    const options = ((locations.body && locations.body.locations) || [])
      .map((l) => `<option value="${escapeHtml(l.location_id)}">${escapeHtml(l.name)}</option>`)
      .join('');

    const eventRows = ((events.body && events.body.events) || [])
      .map(
        (e) =>
          `<tr><td>${escapeHtml(formatTime(e.scanned_at))}</td><td>${escapeHtml(e.result)}</td><td>${escapeHtml(e.reason || '-')}</td><td>${escapeHtml(e.location_name || '-')}</td><td>${escapeHtml(e.user_id || '-')}</td></tr>`
      )
      .join('');
    const scans =
      events.status === 200
        ? `<table><thead><tr><th>Time (UTC)</th><th>Result</th><th>Reason</th><th>Gate</th><th>User</th></tr></thead><tbody>${eventRows || '<tr><td colspan="5">No scans yet.</td></tr>'}</tbody></table>`
        : '<p class="flash flash-error">Scan log is not available right now.</p>';

    const logRows = ((logs.body && logs.body.logs) || [])
      .map(
        (l) =>
          `<tr><td>${escapeHtml(formatTime(l.created_at))}</td><td>${escapeHtml(l.source_service)}</td><td>${escapeHtml(l.event_type)}</td><td>${escapeHtml(l.user_id || '-')}</td></tr>`
      )
      .join('');
    const audit =
      logs.status === 200
        ? `<table><thead><tr><th>Time (UTC)</th><th>Source</th><th>Event</th><th>User</th></tr></thead><tbody>${logRows || '<tr><td colspan="4">No events yet.</td></tr>'}</tbody></table>`
        : '<p class="flash flash-error">Audit log is not available right now.</p>';

    res.send(
      page(
        req,
        'Admin console',
        `<div class="card"><h2>Grant access to a gate</h2>
<form method="post" action="/admin/entitlement">${csrfField(req)}
<label for="ent-user">User id</label><input id="ent-user" name="userId" required maxlength="36" placeholder="shown on the student's digital ID page">
<label for="ent-loc">Gate</label><select id="ent-loc" name="locationId" required>${options}</select>
<label for="ent-until">Access until (optional)</label><input id="ent-until" name="validUntil" type="date">
<p><button type="submit">Grant access</button></p></form></div>
<div class="card"><h2>Revoke a digital ID</h2>
<form method="post" action="/admin/revoke">${csrfField(req)}
<label for="rev-user">User id</label><input id="rev-user" name="userId" required maxlength="36">
<p><button type="submit">Revoke</button></p></form></div>
<h2>Recent gate scans</h2>${scans}
<h2>Recent audit events</h2>${audit}`
      )
    );
  }));

  const field = (v, max) => (typeof v === 'string' && v.length <= max ? v.trim() : '');

  app.post('/admin/entitlement', ...admin, route(async (req, res) => {
    const userId = field(req.body.userId, 36);
    const locationId = Number(field(req.body.locationId, 10));
    const validUntil = field(req.body.validUntil, 10);
    if (!UUID_RE.test(userId)) setFlash(req, 'error', 'Please enter a valid user id (it is shown on the student\'s digital ID page).');
    else if (!Number.isInteger(locationId) || locationId <= 0) setFlash(req, 'error', 'Please choose a gate.');
    else if (validUntil && !DATE_RE.test(validUntil)) setFlash(req, 'error', 'Please use the date format YYYY-MM-DD.');
    else {
      const body = { userId, locationId };
      if (validUntil) body.validUntil = validUntil;
      const r = await api.call(req, 'access', '/access/entitlements', { method: 'POST', body });
      if (r.status === 201) setFlash(req, 'ok', 'Access granted.');
      else setFlash(req, 'error', errorFromReply(r));
    }
    return res.redirect('/admin');
  }));

  app.post('/admin/revoke', ...admin, route(async (req, res) => {
    const userId = field(req.body.userId, 36);
    if (!UUID_RE.test(userId)) {
      setFlash(req, 'error', 'Please enter a valid user id.');
    } else {
      // userId has just been checked to be a UUID, so it is safe to place in the URL.
      const r = await api.call(req, 'access', `/access/credentials/${userId}/revoke`, { method: 'POST' });
      if (r.status === 200) setFlash(req, 'ok', 'Digital ID revoked.');
      else setFlash(req, 'error', errorFromReply(r));
    }
    return res.redirect('/admin');
  }));
};
