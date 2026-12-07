import { ConfigValidationError, parseEnv } from './config/env.js';
import { loadLocalEnvFile } from './config/load-env-file.js';

/**
 * Worker entrypoint. Telemetry must start before the application is imported (instrumentation
 * patches libraries as they load, ADR-0030), so this file stays thin and imports the rest
 * dynamically. With OTEL_ENABLED=false no OpenTelemetry SDK is loaded at all.
 */
async function start(): Promise<void> {
  loadLocalEnvFile();
  const env = parseEnv(process.env); // fail fast with a readable message
  if (env.OTEL_ENABLED) {
    const { startTelemetry } = await import('./platform/observability/start-telemetry.js');
    startTelemetry(env, 'worker');
    const { monitorProcessErrors } = await import('./platform/observability/error-reporting.js');
    monitorProcessErrors();
  }
  const { bootstrap } = await import('./worker.bootstrap.js');
  await bootstrap();
}

start().catch((error: unknown) => {
  console.error(error instanceof ConfigValidationError ? error.message : error);
  process.exit(1);
});
