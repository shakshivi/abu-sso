'use strict';
const { start } = require('./start');

start({
  port: Number(process.env.LMS_PORT) || 4001,
  clientId: 'mock-lms',
  config: {
    title: 'Moodle LMS (mock)',
    nav: [{ href: '/', label: 'Home' }, { href: '/gradebook', label: 'Gradebook', roles: ['staff', 'admin'] }],
    peer: { name: 'Portal (mock)', url: 'http://localhost:4000' },
    restricted: { path: '/gradebook', title: 'Gradebook', roles: ['staff', 'admin'] },
  },
});
