'use strict';
const { start } = require('./start');

start({
  port: Number(process.env.LMS_PORT) || 4001,
  clientId: 'mock-lms',
  config: {
    title: 'Moodle LMS (mock)',
    peer: { name: 'Student Portal (mock)', url: 'http://localhost:4000' },
    restricted: { path: '/gradebook', title: 'Gradebook', roles: ['staff', 'admin'] },
  },
});
