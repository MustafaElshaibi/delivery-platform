// Shared Jest configuration. NestJS 12 is ESM-only, so tests run through ts-jest in ESM mode
// with `node --experimental-vm-modules` (see docs/adr/0002-toolchain-versions.md).
// Consequence: use dependency injection overrides instead of jest.mock() for module mocking.
export default {
  testEnvironment: 'node',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true, tsconfig: '<rootDir>/tsconfig.json' }],
  },
  setupFiles: ['<rootDir>/test/setup-env.ts'],
  clearMocks: true,
};
