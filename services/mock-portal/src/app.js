'use strict';
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const { errorText } = require('./messages');

const HTML_ESCAPES = new Map([['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;']]);
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES.get(c));

const STYLE = `body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.5}
a.button,button{display:inline-block;padding:.6rem 1rem;border:0;border-radius:6px;background:#1f3864;color:#fff;text-decoration:none;font-size:1rem;cursor:pointer}
.card{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}.role{background:#eaf1fb;border-radius:4px;padding:.1rem .5rem;margin-right:.3rem}
.nav{border-bottom:1px solid #ddd;padding-bottom:.5rem}.nav a{margin-right:1rem}
.flash{padding:.6rem .8rem;border-radius:6px;margin:1rem 0}.flash-ok{background:#e6f4ea;border:1px solid #2e7d32}.flash-error{background:#fdecea;border:1px solid #c62828}
label{display:block;margin:.5rem 0 .2rem;font-weight:600}input,select,textarea{width:100%;box-sizing:border-box;padding:.5rem;font-size:1rem}
table{border-collapse:collapse;width:100%;margin:.5rem 0}th,td{border-bottom:1px solid #ddd;text-align:left;padding:.35rem .5rem;font-size:.92rem}
.result{padding:1.2rem;border-radius:10px;margin:1rem 0;font-size:1.3rem;font-weight:700}
.result.granted{background:#e6f4ea;border:3px solid #2e7d32;color:#1b5e20}.result.denied{background:#fdecea;border:3px solid #c62828;color:#b71c1c}
.muted{color:#555;font-size:.9rem}#qr-image{width:260px;height:260px;display:block;margin:1rem 0}`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>${STYLE}</style></head>
<body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

const MODULES = new Map([
  ['wallet', () => require('./modules/wallet')],
  ['id', () => require('./modules/id')],
  ['admin', () => require('./modules/admin')],
  ['gate', () => require('./modules/gate')],
]);

/**
 * A mock campus service that delegates login to ABU-SSO. Used for the student portal, the LMS and the gate.
 * When `api` is given, feature modules can call the wallet, access and audit services for the signed-in user.
 */
function createApp({ oidc, config, sessionSecret, secureCookies = false, idpOrigin = 'http://localhost:8080', api, modules = [] }) {
  const app = express();
  app.disable('x-powered-by');
  // Helmet's default CSP has form-action 'self', and browsers also apply it to redirects that follow a form post.
  // Sign-out posts to /logout and then redirects to the identity provider, so its origin must be allowed.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'form-action': ["'self'", idpOrigin] },
      },
    })
  );
  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '5m' }));
  app.use(express.urlencoded({ extended: false, limit: '10kb' }));
  app.use(
    session({
      name: 'abusso.sid',
      secret: sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: secureCookies, maxAge: 30 * 60 * 1000 },
    })
  );

  // ---- CSRF protection: every state-changing request from a signed-in user must carry the session's secret token ----
  const csrfToken = (req) => {
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(16).toString('hex');
    return req.session.csrf;
  };
  const csrfField = (req) => `<input type="hidden" name="_csrf" value="${csrfToken(req)}">`;
  app.use((req, res, next) => {
    if (req.method !== 'POST' || !req.session.user) return next(); // anonymous requests are stopped by the routes' own sign-in check
    const sent = String((req.body && req.body._csrf) || req.get('x-csrf-token') || '');
    const expected = String(req.session.csrf || '');
    const ok = expected.length > 0 && sent.length === expected.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
    if (ok) return next();
    if (String(req.get('accept') || '').includes('application/json')) return res.status(403).json({ error: 'csrf' });
    return res.status(403).send(page('Request blocked', '<p>This request could not be verified. Please go back, reload the page and try again.</p><p><a href="/">Home</a></p>'));
  });

  // ---- helpers shared with feature modules ----
  const setFlash = (req, kind, message) => {
    req.session.flash = { kind, message };
  };
  const takeFlash = (req) => {
    const f = req.session.flash;
    delete req.session.flash;
    return f;
  };
  function layout(req, title, body) {
    const user = req.session.user;
    const nav = (config.nav || [])
      .filter((n) => !n.roles || (user && n.roles.some((r) => user.roles.includes(r))))
      .map((n) => `<a href="${escapeHtml(n.href)}">${escapeHtml(n.label)}</a>`)
      .join('');
    const flash = takeFlash(req);
    const flashHtml = flash ? `<p class="flash flash-${flash.kind === 'ok' ? 'ok' : 'error'}" role="status">${escapeHtml(flash.message)}</p>` : '';
    return page(title, `<p class="nav">${nav}</p>${flashHtml}${body}`);
  }
  const requireLogin = (req, res, next) => (req.session.user ? next() : res.redirect('/login'));
  const requireRole = (...roles) => (req, res, next) =>
    req.session.user.roles.some((r) => roles.includes(r))
      ? next()
      : res.status(403).send(page('Access denied', `<p>Your roles do not allow access to this page.</p><p><a href="/">Back</a></p>`));
  /** For fetch() endpoints: JSON errors instead of redirects or HTML. */
  const jsonGuard = (...roles) => (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ error: 'unauthenticated', message: errorText('unauthenticated') });
    if (!req.session.user.roles.some((r) => roles.includes(r))) return res.status(403).json({ error: 'forbidden', message: errorText('forbidden') });
    return next();
  };
  /** Wraps an async handler: an ended session goes back to sign-in, any other error reaches the error page. */
  const route = (handler, { json = false } = {}) => async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err && err.code === 'SESSION_EXPIRED') {
        return req.session.destroy(() => (json ? res.status(401).json({ error: 'session_expired', message: errorText('session_expired') }) : res.redirect('/login')));
      }
      return next(err);
    }
  };
  const ctx = { app, config, api, page: layout, escapeHtml, csrfField, csrfToken, setFlash, requireLogin, requireRole, jsonGuard, route };

  // ---- core routes ----
  app.get('/', (req, res) => {
    const user = req.session.user;
    if (!user) {
      return res.send(page(config.title, `<p>You are not signed in.</p><p><a class="button" href="/login">Sign in with ABU-SSO</a></p>`));
    }
    const roles = user.roles.map((r) => `<span class="role">${escapeHtml(r)}</span>`).join('');
    const links = [];
    if (config.restricted) {
      links.push(`<li><a href="${escapeHtml(config.restricted.path)}">${escapeHtml(config.restricted.title)}</a> (needs: ${config.restricted.roles.map(escapeHtml).join(', ')})</li>`);
    }
    if (config.peer) {
      links.push(`<li><a href="${escapeHtml(config.peer.url)}">Open ${escapeHtml(config.peer.name)}</a> (single sign-on: no second login)</li>`);
    }
    res.send(
      layout(
        req,
        config.title,
        `<div class="card"><p>Welcome, <strong>${escapeHtml(user.name || user.username)}</strong> (${escapeHtml(user.username)})</p><p>Roles: ${roles}</p></div>
<ul>${links.join('')}</ul>
<form method="post" action="/logout">${csrfField(req)}<button type="submit">Sign out</button></form>`
      )
    );
  });

  app.get('/login', (req, res) => res.redirect(oidc.buildLoginRedirect(req.session)));

  app.get('/callback', async (req, res) => {
    let user;
    try {
      user = await oidc.handleCallback(req.session, req.query);
    } catch (err) {
      console.error('login failed:', err.message);
      return res.status(400).send(page('Sign-in failed', `<p>We could not sign you in.</p><p><a href="/login">Try again</a></p>`));
    }
    // New session id after authentication prevents session fixation.
    req.session.regenerate((err) => {
      if (err) return res.status(500).send(page('Error', '<p>Please try again.</p>'));
      req.session.user = user;
      req.session.save(() => res.redirect('/'));
    });
  });

  if (config.restricted) {
    app.get(config.restricted.path, requireLogin, requireRole(...config.restricted.roles), (req, res) =>
      res.send(layout(req, config.restricted.title, `<p>You have access to the ${escapeHtml(config.restricted.title)}.</p><p><a href="/">Back</a></p>`))
    );
  }

  app.post('/logout', (req, res) => {
    const idTokenHint = req.session.user && req.session.user.idToken;
    req.session.destroy(() => {
      res.clearCookie('abusso.sid');
      res.redirect(oidc.buildLogoutUrl(idTokenHint));
    });
  });

  // ---- feature modules (wallet, digital ID, admin console, gate) ----
  for (const name of modules) {
    const load = MODULES.get(name);
    if (!load) throw new Error(`unknown module: ${name}`);
    if (!api) throw new Error(`module "${name}" needs an api client`);
    load()(ctx);
  }

  app.use((err, req, res, next) => {
    console.error('portal error:', err); // details stay in the server log, never in the page
    res.status(500).send(page('Something went wrong', '<p>Please try again in a moment.</p><p><a href="/">Home</a></p>'));
  });

  return app;
}

module.exports = { createApp, escapeHtml, page };
