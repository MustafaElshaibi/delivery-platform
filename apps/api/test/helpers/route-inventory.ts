import { type INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '../../src/platform/http/public.decorator.js';

export interface LiveRoute {
  /** `GET /merchant/stores/:storeId` (without the global prefix). */
  route: string;
  isPublic: boolean;
  /** Required permissions, sorted and joined with `+`; `-` when a session alone is enough. */
  permission: string;
  /** Whether `@RequireRecentAuth` marks the route (some policy routes also decide in the service). */
  stepUp: boolean;
}

/** The metadata key of `@RequirePermissions` (auth.guards.ts). */
const REQUIRED_PERMISSIONS = 'dp:required-permissions';
/** The metadata key of `@RequireRecentAuth` (auth.guards.ts). */
const RECENT_AUTH = 'dp:recent-auth';

/** Every HTTP route of the running application, read the way the guards read it. */
export function liveRoutes(app: INestApplication): LiveRoute[] {
  const reflector = new Reflector();
  const found: LiveRoute[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const type = wrapper.metatype as (new () => object) | null;
      if (!type?.prototype) continue;
      const prefix = Reflect.getMetadata(PATH_METADATA, type) as string | undefined;
      const prototype = type.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined) continue;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
        const required = reflector.getAllAndOverride<string[] | undefined>(REQUIRED_PERMISSIONS, [
          handler,
          type,
        ]);
        const full = `/${prefix ?? ''}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
        found.push({
          route: `${RequestMethod[method]} ${full}`,
          isPublic: reflector.getAllAndOverride<boolean>(IS_PUBLIC, [handler, type]) === true,
          permission: required?.length ? [...required].sort().join('+') : '-',
          stepUp: reflector.getAllAndOverride<boolean>(RECENT_AUTH, [handler, type]) === true,
        });
      }
    }
  }
  return found.sort((a, b) => a.route.localeCompare(b.route));
}
