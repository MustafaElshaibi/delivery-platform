import base from './jest.base.config.js';

/**
 * Integration tests against REAL PostgreSQL and Redis (the *_test database from .env.test).
 * Requires `pnpm infra:up` and `pnpm db:migrate:test`. Run serially (--runInBand).
 */
export default {
  ...base,
  displayName: 'integration',
  roots: ['<rootDir>/test/integration'],
  testRegex: '.*\\.int-spec\\.ts$',
  testTimeout: 30000,
};
