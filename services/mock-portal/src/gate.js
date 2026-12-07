'use strict';
const { start } = require('./start');

start({
  port: Number(process.env.GATE_PORT) || 4002,
  clientId: 'mock-gate',
  modules: ['gate'],
  config: {
    title: 'Gate Verifier (mock)',
    nav: [{ href: '/', label: 'Home' }, { href: '/scan', label: 'Scan', roles: ['verifier'] }],
  },
});
