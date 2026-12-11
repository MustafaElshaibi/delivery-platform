import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import type { AppEnv } from './config/env.js';
import { configureApp } from './platform/http/configure-app.js';

/** Boots the HTTP API; imported by main.ts after telemetry. */
export async function bootstrap(env: AppEnv): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // Payment webhooks are verified over the exact raw bytes (T-PAYMENT-003).
    rawBody: true,
    abortOnError: false,
  });
  app.useLogger(app.get(Logger));
  configureApp(app, env);
  await app.listen(env.APP_PORT);
}
