import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const IS_PUBLIC = 'dp:is-public';
/** OpenAPI marker consumed (and removed) by buildOpenApiDocument → `security: []`. */
export const PUBLIC_OPENAPI_EXTENSION = 'x-dp-public';

/**
 * Routes are authenticated by default (global AuthGuard) and the OpenAPI document declares
 * bearer auth at the root. `@Public()` opts a route or controller out of BOTH, so the published
 * contract always matches runtime behaviour. Use only for endpoints that must work without a
 * session.
 */
export const Public = () =>
  applyDecorators(SetMetadata(IS_PUBLIC, true), ApiExtension(PUBLIC_OPENAPI_EXTENSION, true));
