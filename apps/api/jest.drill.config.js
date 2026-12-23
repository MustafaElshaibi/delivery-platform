import base from './jest.base.config.js';

/**
 * Drills against a throwaway server that the runner script creates and removes
 * (`pnpm disk-full:drill`). Never part of the other suites: a drill breaks its database.
 */
export default {
  ...base,
  displayName: 'drill',
  roots: ['<rootDir>/test/drills'],
  testRegex: '.*\\.drill-spec\\.ts$',
  testTimeout: 90_000,
};
