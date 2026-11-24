import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { ConfigValidationError, parseEnv } from './config/env.js';
import { loadLocalEnvFile } from './config/load-env-file.js';
import { configureApp } from './platform/http/configure-app.js';

/** HTTP API entrypoint. */
async function bootstrap(): Promise<void> {
  loadLocalEnvFile();
  const env = parseEnv(process.env); // fail fast with a readable message

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    abortOnError: false,
  });
  app.useLogger(app.get(Logger));
  configureApp(app, env);
  await app.listen(env.APP_PORT);
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof ConfigValidationError ? error.message : error);
  process.exit(1);
});
