import base from './jest.base.config.js';

/** Unit tests: pure logic, no database/Redis. Co-located as `*.spec.ts` under src/. */
export default {
  ...base,
  displayName: 'unit',
  roots: ['<rootDir>/src'],
  testRegex: '.*\\.spec\\.ts$',
};
