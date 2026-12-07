(function () {
  'use strict';
  var card = document.getElementById('id-card');
  var img = document.getElementById('qr-image');
  var box = document.getElementById('token-box');
  var status = document.getElementById('qr-status');
  var button = document.getElementById('refresh-btn');
  var csrf = card.getAttribute('data-csrf');
  var expiresAt = 0;
  var ticker = null;
  var loading = false;

  function setStatus(text) {
    status.textContent = text;
  }

  function showError(message) {
    img.hidden = true;
    img.removeAttribute('src');
    box.value = '';
    clearInterval(ticker);
    setStatus(message);
  }

  function startCountdown() {
    clearInterval(ticker);
    ticker = setInterval(function () {
      var left = Math.round((expiresAt - Date.now()) / 1000);
      if (left <= 5) {
        load(); // get a fresh code a few seconds before this one stops working
        return;
      }
      setStatus('This code is valid for ' + left + ' more seconds.');
    }, 1000);
  }

  function load() {
    if (loading) return;
    loading = true;
    clearInterval(ticker);
    setStatus('Getting your QR code...');
    fetch('/id/qr', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-CSRF-Token': csrf, Accept: 'application/json' },
    })
      .then(function (res) {
        return res.json().then(function (body) {
          return { ok: res.ok, status: res.status, body: body };
        });
      })
      .then(function (r) {
        loading = false;
        if (!r.ok) {
          if (r.status === 401) {
            window.location.href = '/login';
            return;
          }
          showError(r.body.message || 'Could not get a QR code.');
          return;
        }
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.body.qrSvg);
        img.hidden = false;
        box.value = r.body.token;
        expiresAt = new Date(r.body.expiresAt).getTime();
        startCountdown();
      })
      .catch(function () {
        loading = false;
        showError('Could not reach the server. Please try again.');
      });
  }

  button.addEventListener('click', load);
  load();
})();
