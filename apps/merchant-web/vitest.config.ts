import { defineConfig } from 'vitest/config';

/** Unit tests for server-side BFF helpers (no browser, no Start plugin). */
export default defineConfig({
  test: { environment: 'node', include: ['tests/unit/**/*.test.ts'] },
});
