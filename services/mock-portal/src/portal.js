'use strict';
const { start } = require('./start');

start({
  port: Number(process.env.PORTAL_PORT) || 4000,
  clientId: 'mock-portal',
  modules: ['wallet', 'id', 'admin'],
  config: {
    title: 'Portal (mock)',
    nav: [
      { href: '/', label: 'Home' },
      { href: '/wallet', label: 'My wallet', roles: ['student', 'staff'] },
      { href: '/id', label: 'My digital ID', roles: ['student', 'staff'] },
      { href: '/admin', label: 'Admin console', roles: ['admin'] },
    ],
    peer: { name: 'Moodle LMS (mock)', url: 'http://localhost:4001' },
    restricted: { path: '/reports', title: 'Staff reports', roles: ['staff', 'admin'] },
  },
});
