import { defineConfig, devices } from '@playwright/test';
import { API_PORT, apiTestEnv, ENGLISH, WEB_PORT } from './tests/e2e/env';

const CHROMIUM_PATH = process.env.E2E_CHROMIUM_PATH;

/**
 * End-to-end tests: real browser → merchant-web BFF (vite dev) → real NestJS API → real PostgreSQL
 * (the *_test database from .env.test) and Redis. Requires `pnpm infra:up`,
 * `pnpm db:migrate:test`, and a built API (the `test:e2e` script builds it).
 * Do not run at the same time as the API integration tests or the admin-web e2e tests (shared test
 * database; all take the same advisory lock).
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
      env: apiTestEnv(),
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite dev --port ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/login`,
      env: {
        API_BASE_URL: `http://localhost:${API_PORT}`,
        // The live board connects from the browser to this run's API.
        API_PUBLIC_URL: `http://localhost:${API_PORT}`,
        COOKIE_SECURE: 'false',
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
