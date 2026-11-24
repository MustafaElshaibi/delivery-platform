import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { AppEnv } from '../../config/env.js';
import { buildOpenApiDocument } from './openapi.js';
import { requestIdMiddleware } from './request-id.js';
import { createValidationPipe } from './validation.js';

export const API_PREFIX = 'api/v1';
export const JSON_BODY_LIMIT = '100kb';

/**
 * HTTP pipeline shared by main.ts and the e2e tests, so tests exercise the real configuration.
 * Exception filter and envelope interceptor are registered as APP_FILTER/APP_INTERCEPTOR
 * providers in AppModule (they need DI).
 */
export function configureApp(app: INestApplication, env: AppEnv): void {
  const express = app as NestExpressApplication;

  express.disable('x-powered-by');
  express.set('trust proxy', env.TRUST_PROXY_HOPS);
  express.use(requestIdMiddleware);
  express.use(helmet());
  express.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  express.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    exposedHeaders: ['x-request-id'],
  });

  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();

  if (env.SWAGGER_ENABLED) {
    SwaggerModule.setup('api/docs', app, () => buildOpenApiDocument(app));
  }
}
