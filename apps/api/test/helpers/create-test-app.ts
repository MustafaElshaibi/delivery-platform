import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { parseEnv } from '../../src/config/env.js';
import { configureApp } from '../../src/platform/http/configure-app.js';

/**
 * Boots the real AppModule with the production HTTP pipeline (configureApp), optionally adding
 * test-only controllers. Uses the test environment from .env.test.
 */
export async function createTestApp(
  extraControllers: Type<unknown>[] = [],
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extraControllers,
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false, rawBody: true });
  configureApp(app, parseEnv(process.env));
  await app.init();
  return app;
}
