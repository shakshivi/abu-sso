'use strict';
// Static analysis (SAST): general code-quality rules plus the security plugin, which flags risky patterns such as
// dynamic regular expressions, unsafe object access, child processes and weak randomness.
const js = require('@eslint/js');
const globals = require('globals');
const security = require('eslint-plugin-security');

module.exports = [
  { ignores: ['node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  security.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_|^next$' }] },
  },
  {
    files: ['services/mock-portal/public/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
  {
    files: ['**/*.test.js', '**/tests/**', 'test/**'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
  },
];
