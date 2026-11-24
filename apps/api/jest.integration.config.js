import base from './jest.base.config.js';

/**
 * Integration tests against REAL PostgreSQL and Redis (the *_test database from .env.test).
 * Requires `pnpm infra:up` and `pnpm db:migrate:test`. Runs serially and holds a database
 * advisory lock for the whole run (see test/integration/global-setup.ts). A JSON report of every
 * run is written to test-results/integration.json so failures can be analysed afterwards.
 */
export default {
  ...base,
  displayName: 'integration',
  roots: ['<rootDir>/test/integration'],
  testRegex: '.*\\.int-spec\\.ts$',
  testTimeout: 30000,
  globalSetup: '<rootDir>/test/integration/global-setup.ts',
  globalTeardown: '<rootDir>/test/integration/global-teardown.ts',
};
