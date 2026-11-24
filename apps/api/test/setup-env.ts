import { loadTestEnv } from './load-test-env.js';

// Tests always use the separate test configuration (.env.test → *_test database, Redis DB 1).
loadTestEnv();
