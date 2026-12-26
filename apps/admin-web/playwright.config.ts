import { defineConfig, devices } from '@playwright/test';
import { API_PORT, apiTestEnv, ENGLISH, WEB_PORT } from './tests/e2e/env';

const CHROMIUM_PATH = process.env.E2E_CHROMIUM_PATH;
// CI tests the production build behind its real server: `vite dev` compiles on request, and on a busy
// machine a page can stay without its scripts. Needs `vite build` and dist/serve.mjs (docs/testing.md).
const BUILT = process.env.E2E_WEB_BUILT === 'true';

/**
 * End-to-end tests: real browser → admin-web BFF (vite dev, or the build with
 * E2E_WEB_BUILT=true) → real NestJS API → real PostgreSQL
 * (the *_test database from .env.test) and Redis. Requires `pnpm infra:up`,
 * `pnpm db:migrate:test`, and a built API (the `test:e2e` script builds it).
 * Do not run at the same time as the API integration tests (shared test database; both take
 * the same advisory lock).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    storageState: ENGLISH,
    // A step that cannot be done says so itself, instead of using up the time of its whole test.
    actionTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // `channel: 'chromium'` runs the full Chromium build in headless mode (installed by
  // `playwright install chromium`), instead of the separate headless-shell download.
  // E2E_CHROMIUM_PATH: a machine with a preinstalled browser runs that executable instead.
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(CHROMIUM_PATH
          ? { launchOptions: { executablePath: CHROMIUM_PATH } }
          : { channel: 'chromium' }),
      },
    },
  ],
  webServer: [
    {
      command: 'node ../api/dist/main.js',
      url: `http://localhost:${API_PORT}/api/v1/health/live`,
      env: { ...apiTestEnv(), PAYMENT_PROVIDER: 'fake-sandbox' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: BUILT
        ? 'node --env-file=.env dist/serve.mjs'
        : `pnpm exec vite dev --port ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      env: {
        API_BASE_URL: `http://localhost:${API_PORT}`,
        COOKIE_SECURE: 'false',
        PORT: String(WEB_PORT),
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
