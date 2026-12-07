'use strict';
const { errorFromReply, denialText } = require('../messages');
const { formatTime } = require('./format');

/** Mock gate (UC-03): a gate operator pastes the QR text and sees a clear granted or denied result. */
module.exports = function gateModule({ app, api, page, escapeHtml, csrfField, setFlash, requireLogin, requireRole, route }) {
  const operator = [requireLogin, requireRole('verifier')];

  app.get('/scan', ...operator, route(async (req, res) => {
    const locations = await api.call(req, 'access', '/access/locations');
    const options = ((locations.body && locations.body.locations) || [])
      .map((l) => `<option value="${escapeHtml(l.location_id)}">${escapeHtml(l.name)}</option>`)
      .join('');

    const result = req.session.scanResult;
    delete req.session.scanResult; // shown once
    let banner = '';
    if (result && result.result === 'granted') {
      banner = `<div class="result granted" role="status">ACCESS GRANTED<br><span style="font-size:1rem">${escapeHtml(result.name || '')} at ${escapeHtml(result.location)}</span></div>`;
    } else if (result) {
      banner = `<div class="result denied" role="alert">ACCESS DENIED<br><span style="font-size:1rem">${escapeHtml(denialText(result.reason))}</span></div>`;
    }
    const history = (req.session.scanHistory || [])
      .map(
        (h) =>
          `<li class="history-item ${h.result === 'granted' ? 'granted' : 'denied'}">${escapeHtml(h.at)} UTC: ${h.result === 'granted' ? 'GRANTED' : 'DENIED'} at ${escapeHtml(h.location)}</li>`
      )
      .join('');

    res.send(
      page(
        req,
        'Gate scanner',
        `${banner}
<div class="card"><form method="post" action="/scan">${csrfField(req)}
<label for="scan-loc">This gate</label><select id="scan-loc" name="locationId" required>${options}</select>
<label for="scan-token">QR text (paste it here)</label><textarea id="scan-token" name="token" rows="5" required maxlength="2048" placeholder="abu1...."></textarea>
<p><button type="submit">Check</button></p></form></div>
<h2>Recent scans</h2><ul>${history || '<li class="muted">None yet.</li>'}</ul>`
      )
    );
  }));

  app.post('/scan', ...operator, route(async (req, res) => {
    const token = typeof req.body.token === 'string' ? req.body.token.trim() : '';
    const locationId = Number(req.body.locationId);
    if (!token || token.length > 2048 || !Number.isInteger(locationId) || locationId <= 0) {
      setFlash(req, 'error', 'Paste the QR text and choose a gate.');
      return res.redirect('/scan');
    }
    const r = await api.call(req, 'access', '/access/verify', { method: 'POST', body: { token, locationId } });
    if (r.status !== 200) {
      setFlash(req, 'error', errorFromReply(r));
      return res.redirect('/scan');
    }
    req.session.scanResult = r.body;
    const history = req.session.scanHistory || [];
    history.unshift({ at: formatTime(new Date().toISOString()), result: r.body.result, location: r.body.location });
    req.session.scanHistory = history.slice(0, 5);
    return res.redirect('/scan');
  }));
};
