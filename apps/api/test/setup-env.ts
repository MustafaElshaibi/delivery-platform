import { randomBytes } from 'node:crypto';
import { loadTestEnv } from './load-test-env.js';

// Tests always use the separate test configuration (.env.test → *_test database, Redis DB 1).
loadTestEnv();
// A throwaway key per test run, so no key is committed anywhere.
process.env.COMMUNICATION_CREDENTIALS_KEY ||= randomBytes(32).toString('base64');
