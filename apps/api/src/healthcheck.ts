import { existsSync, statSync } from 'node:fs';

/**
 * Container HEALTHCHECK for the single API/worker image (apps/api/Dockerfile).
 * - Worker containers: healthy while the outbox relay loop keeps touching WORKER_HEARTBEAT_FILE
 *   (the worker has no HTTP server).
 * - API containers: the file never exists there, so check HTTP liveness instead.
 * Exit code 0 = healthy, 1 = unhealthy.
 */
const HEARTBEAT_MAX_AGE_MS = 30_000;

async function check(): Promise<boolean> {
  const heartbeat = process.env.WORKER_HEARTBEAT_FILE;
  if (heartbeat && existsSync(heartbeat)) {
    return Date.now() - statSync(heartbeat).mtimeMs < HEARTBEAT_MAX_AGE_MS;
  }
  const port = process.env.APP_PORT ?? '3000';
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/health/live`, {
    signal: AbortSignal.timeout(2500),
  });
  return response.ok;
}

check()
  .then((healthy) => process.exit(healthy ? 0 : 1))
  .catch(() => process.exit(1));
