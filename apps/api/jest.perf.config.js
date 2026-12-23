import base from './jest.base.config.js';

/**
 * Measurements on generated data in the *_test database (`pnpm --filter @dp/api search:perf`).
 * Run by hand, never part of the other suites. The rows stay: `db:test:reset` afterwards.
 */
export default {
  ...base,
  displayName: 'perf',
  roots: ['<rootDir>/test/perf'],
  testRegex: '.*\\.perf-spec\\.ts$',
  testTimeout: 600_000,
  globalSetup: '<rootDir>/test/integration/global-setup.ts',
  globalTeardown: '<rootDir>/test/integration/global-teardown.ts',
};
