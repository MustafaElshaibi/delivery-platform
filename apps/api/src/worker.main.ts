import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { ConfigValidationError, parseEnv } from './config/env.js';
import { loadLocalEnvFile } from './config/load-env-file.js';
import { WorkerModule } from './worker.module.js';

/**
 * Worker entrypoint: same codebase and business rules as the API, no HTTP server.
 * SIGTERM/SIGINT trigger graceful shutdown (relay stops, BullMQ waits for in-flight jobs).
 */
async function bootstrap(): Promise<void> {
  loadLocalEnvFile();
  parseEnv(process.env); // fail fast with a readable message

  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
    abortOnError: false,
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof ConfigValidationError ? error.message : error);
  process.exit(1);
});
