'use strict';
const { start } = require('./start');

start({
  port: Number(process.env.PORTAL_PORT) || 4000,
  clientId: 'mock-portal',
  config: {
    title: 'Student Portal (mock)',
    peer: { name: 'Moodle LMS (mock)', url: 'http://localhost:4001' },
    restricted: { path: '/admin', title: 'Admin console', roles: ['admin'] },
  },
});
