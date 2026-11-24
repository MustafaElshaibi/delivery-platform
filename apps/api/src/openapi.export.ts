import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { AppModule } from './app.module.js';
import { API_PREFIX } from './platform/http/configure-app.js';
import { buildOpenApiDocument } from './platform/http/openapi.js';

/**
 * Writes the OpenAPI contract to packages/api-spec/openapi.json (source for generated
 * TypeScript and Dart clients). Uses Nest "preview" mode: no providers are instantiated, so no
 * database, Redis or secrets are required (works in CI).
 */
async function exportSpec(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    preview: true,
    logger: false,
    abortOnError: false,
  });
  app.setGlobalPrefix(API_PREFIX);
  const document = buildOpenApiDocument(app);
  const target = resolve(import.meta.dirname, '../../../packages/api-spec/openapi.json');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
  await app.close();
  console.error(`OpenAPI spec written to ${target}`);
}

exportSpec().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
