import type { IncomingMessage, ServerResponse } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { AppEnv } from '../../config/env.js';
import { buildOpenApiDocument } from './openapi.js';
import { RedisIoAdapter } from '../realtime/redis-io.adapter.js';
import { requestIdMiddleware } from './request-id.js';
import { createValidationPipe } from './validation.js';

export const API_PREFIX = 'api/v1';
const SWAGGER_PATH = 'api/docs';
export const JSON_BODY_LIMIT = '100kb';
/**
 * Service-area boundaries only: up to 10 000 positions (MAX_VERTICES) at full GeoJSON precision
 * is about 400 kB compact (ADR-0010). Every other route keeps the 100 kB limit.
 */
export const GEO_JSON_BODY_LIMIT = '512kb';
const GEO_ADMIN_PATH = `/${API_PREFIX}/admin/geo/`;
/**
 * Catalogue import only (T-CATALOG-007): a file of up to 512 kB sent as base64.
 */
export const CATALOG_IMPORT_BODY_LIMIT = '1mb';
const CATALOG_IMPORT_PATH = new RegExp(
  `^/${API_PREFIX}/merchant/stores/[^/]+/catalog/import(/preview)?/?(\\?|$)`,
  'i',
);
/** Provider webhooks: signed over the exact raw bytes, with their own size limit (§5.1). */
export const PAYMENT_WEBHOOK_PATH = `/${API_PREFIX}/payments/webhooks/`;
/** Payout provider webhooks (settlement R7) are verified over the same raw bytes. */
export const PAYOUT_WEBHOOK_PATH = `/${API_PREFIX}/settlements/payout-webhooks/`;

/** Providers' delivery receipts (ADR-0026): signed over the raw bytes, JSON or a form. */
export const DELIVERY_RECEIPT_PATH = `/${API_PREFIX}/communications/receipts/`;
export const DELIVERY_RECEIPT_BODY_LIMIT = '256kb';

/** The API answers data, never a page: nothing loads, frames or rebases it (ASVS 3.4.3, 3.4.6). */
const API_CONTENT_SECURITY_POLICY = {
  useDefaults: false,
  directives: {
    defaultSrc: ["'none'"],
    frameAncestors: ["'none'"],
    baseUri: ["'none'"],
  },
};

function isJson(req: IncomingMessage): boolean {
  const type = (req.headers['content-type'] ?? '').toLowerCase();
  return type.startsWith('application/json') || /\+json\b/.test(type);
}

/**
 * HTTP pipeline shared by main.ts and the e2e tests, so tests exercise the real configuration.
 * Exception filter and envelope interceptor are registered as APP_FILTER/APP_INTERCEPTOR
 * providers in AppModule (they need DI).
 */
/**
 * Which proxies may tell the API the client's address (X-Forwarded-For), so rate limits and
 * audit logs see the real client: trusted ranges when configured, else a fixed hop count.
 */
export function trustProxySetting(
  env: Pick<AppEnv, 'TRUST_PROXY_HOPS' | 'TRUST_PROXY_SUBNETS'>,
): number | string[] {
  return env.TRUST_PROXY_SUBNETS.length > 0 ? env.TRUST_PROXY_SUBNETS : env.TRUST_PROXY_HOPS;
}

export function configureApp(app: INestApplication, env: AppEnv): void {
  const express = app as NestExpressApplication;

  express.disable('x-powered-by');
  express.set('trust proxy', trustProxySetting(env));
  express.use(requestIdMiddleware);
  express.use(helmet({ contentSecurityPolicy: API_CONTENT_SECURITY_POLICY }));
  // Swagger UI (development) is a page with its own scripts and styles: helmet's page policy.
  if (env.SWAGGER_ENABLED) express.use(`/${SWAGGER_PATH}`, helmet());
  // Answers carry account data: no browser or shared cache may keep them. A route that is meant
  // to be cached (public branding) sets its own header over this one.
  express.use((_req: IncomingMessage, res: ServerResponse, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Receipts are read as bytes whatever their type; the signature is checked before parsing.
  express.useBodyParser('raw', {
    limit: DELIVERY_RECEIPT_BODY_LIMIT,
    type: (req: IncomingMessage) => (req.url ?? '').startsWith(DELIVERY_RECEIPT_PATH),
  });
  // The webhook parser keeps `req.rawBody` for the signature and enforces PAYMENT_WEBHOOK_MAX_BYTES.
  express.useBodyParser('json', {
    limit: env.PAYMENT_WEBHOOK_MAX_BYTES,
    type: (req: IncomingMessage) =>
      isJson(req) &&
      ((req.url ?? '').startsWith(PAYMENT_WEBHOOK_PATH) ||
        (req.url ?? '').startsWith(PAYOUT_WEBHOOK_PATH)),
  });
  // Order matters: the geo parser runs first and marks the body parsed; the global parser then
  // skips it. For every other request the geo parser declines (type → false).
  express.useBodyParser('json', {
    limit: GEO_JSON_BODY_LIMIT,
    type: (req: IncomingMessage) => isJson(req) && (req.url ?? '').startsWith(GEO_ADMIN_PATH),
  });
  express.useBodyParser('json', {
    limit: CATALOG_IMPORT_BODY_LIMIT,
    type: (req: IncomingMessage) => isJson(req) && CATALOG_IMPORT_PATH.test(req.url ?? ''),
  });
  express.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  express.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    exposedHeaders: ['x-request-id'],
  });

  app.setGlobalPrefix(API_PREFIX);
  // Realtime (T-RT-001): Socket.IO under the API prefix, events from the worker via Redis.
  app.useWebSocketAdapter(
    new RedisIoAdapter(app, env.REDIS_URL, env.CORS_ORIGINS, env.REALTIME_CHANNEL_PREFIX),
  );
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();

  if (env.SWAGGER_ENABLED) {
    SwaggerModule.setup(SWAGGER_PATH, app, () => buildOpenApiDocument(app));
  }
}
