'use strict';
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');

const HTML_ESCAPES = new Map([['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;']]);
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES.get(c));

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:3rem auto;padding:0 1rem;line-height:1.5}
a.button,button{display:inline-block;padding:.6rem 1rem;border:0;border-radius:6px;background:#1f3864;color:#fff;text-decoration:none;font-size:1rem;cursor:pointer}
.card{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}.role{background:#eaf1fb;border-radius:4px;padding:.1rem .5rem;margin-right:.3rem}</style></head>
<body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

/** A mock campus service that delegates login to ABU-SSO. Used for both the student portal and the LMS. */
function createApp({ oidc, config, sessionSecret, secureCookies = false, idpOrigin = 'http://localhost:8080' }) {
  const app = express();
  app.disable('x-powered-by');
  // Helmet's default CSP has form-action 'self', and browsers also apply it to redirects that follow a form
  // post. Sign-out posts to /logout and then redirects to the identity provider, so its origin must be allowed.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'form-action': ["'self'", idpOrigin] },
      },
    })
  );
  app.use(
    session({
      name: 'abusso.sid',
      secret: sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: secureCookies, maxAge: 30 * 60 * 1000 },
    })
  );

  const requireLogin = (req, res, next) => (req.session.user ? next() : res.redirect('/login'));
  const requireRole = (...roles) => (req, res, next) =>
    req.session.user.roles.some((r) => roles.includes(r))
      ? next()
      : res.status(403).send(page('Access denied', `<p>Your roles do not allow access to this page.</p><p><a href="/">Back</a></p>`));

  app.get('/', (req, res) => {
    const user = req.session.user;
    if (!user) {
      return res.send(page(config.title, `<p>You are not signed in.</p><p><a class="button" href="/login">Sign in with ABU-SSO</a></p>`));
    }
    const roles = user.roles.map((r) => `<span class="role">${escapeHtml(r)}</span>`).join('');
    res.send(
      page(
        config.title,
        `<div class="card"><p>Welcome, <strong>${escapeHtml(user.name || user.username)}</strong> (${escapeHtml(user.username)})</p><p>Roles: ${roles}</p></div>
<ul><li><a href="${escapeHtml(config.restricted.path)}">${escapeHtml(config.restricted.title)}</a> (needs: ${config.restricted.roles.map(escapeHtml).join(', ')})</li>
<li><a href="${escapeHtml(config.peer.url)}">Open ${escapeHtml(config.peer.name)}</a> (single sign-on: no second login)</li></ul>
<form method="post" action="/logout"><button type="submit">Sign out</button></form>`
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

  app.get(config.restricted.path, requireLogin, requireRole(...config.restricted.roles), (req, res) =>
    res.send(page(config.restricted.title, `<p>You have access to the ${escapeHtml(config.restricted.title)}.</p><p><a href="/">Back</a></p>`))
  );

  app.post('/logout', (req, res) => {
    const idTokenHint = req.session.user && req.session.user.idToken;
    req.session.destroy(() => {
      res.clearCookie('abusso.sid');
      res.redirect(oidc.buildLogoutUrl(idTokenHint));
    });
  });

  return app;
}

module.exports = { createApp, escapeHtml };
