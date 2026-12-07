import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { WorkerModule } from './worker.module.js';

/**
 * Boots the worker: same codebase and business rules as the API, no HTTP server.
 * SIGTERM/SIGINT trigger graceful shutdown (relay stops, BullMQ waits for in-flight jobs).
 */
export async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
    abortOnError: false,
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
}
