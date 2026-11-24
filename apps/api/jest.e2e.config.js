import base from './jest.base.config.js';

/** HTTP-level tests through Supertest. These must not require PostgreSQL/Redis. */
export default {
  ...base,
  displayName: 'e2e',
  roots: ['<rootDir>/test/e2e'],
  testRegex: '.*\\.e2e-spec\\.ts$',
};
