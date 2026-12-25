import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PinoLogger } from 'nestjs-pino';
import type { Request } from 'express';
import { ApiError } from '../../../platform/http/api-error.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import { IS_PUBLIC } from '../../../platform/http/public.decorator.js';
import { getRequestId } from '../../../platform/http/request-id.js';
import { assertRecentAuth, type Principal, type RequestContext } from '../application/principal.js';
import { SessionService } from '../application/session.service.js';
import type { PermissionValue } from '../domain/permissions.js';
import { AccessTokenService } from '../infrastructure/access-token.service.js';

const ALLOW_MFA_PENDING = 'dp:allow-mfa-pending';
const REQUIRED_PERMISSIONS = 'dp:required-permissions';

const RECENT_AUTH = 'dp:recent-auth';

/** A sensitive route: identity must have been proved recently (T-AUTH-018). */
export const RequireRecentAuth = () => SetMetadata(RECENT_AUTH, true);

/** Allows a route while the session still has to complete or enrol MFA. */
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING, true);

/** Requires ALL listed permissions (resource ownership is still checked in the service). */
export const RequirePermissions = (...permissions: PermissionValue[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

export type AuthenticatedRequest = Request & { principal?: Principal };

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const principal = ctx.switchToHttp().getRequest<AuthenticatedRequest>().principal;
  if (!principal) {
    throw new ApiError(401, ErrorCode.UNAUTHENTICATED, 'Authentication is required.');
  }
  return principal;
});

export const ReqContext = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): RequestContext => {
    const req = ctx.switchToHttp().getRequest<Request>();
    const userAgent = req.headers['user-agent'];
    return {
      requestId: getRequestId(req) ?? null,
      userAgent: typeof userAgent === 'string' ? userAgent : null,
    };
  },
);

/**
 * Global authentication. Verifies the bearer access token, then rebuilds the principal from
 * PostgreSQL (session active, not expired, user ACTIVE, current roles) on EVERY request. There is
 * no authorization cache, so revocation, suspension and role changes apply to the next request,
 * and authentication does not depend on Redis. Non-HTTP contexts (Socket.IO) have their own
 * handshake authentication (T-RT-001).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AccessTokenService,
    private readonly sessions: SessionService,
    private readonly logger: PinoLogger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    const claims = token ? await this.tokens.verify(token) : null;
    const principal = claims
      ? await this.sessions.resolvePrincipal(claims.userId, claims.sessionId)
      : null;
    if (!principal) {
      throw new ApiError(401, ErrorCode.UNAUTHENTICATED, 'Authentication is required.');
    }
    req.principal = principal;
    // Who is acting, on every line this request writes (ASVS 16.2.1). Ids only.
    this.logger.assign({ userId: principal.userId, sessionId: principal.sessionId });

    if (
      principal.mfa !== 'SATISFIED' &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_PENDING, targets)
    ) {
      throw new ApiError(403, 'MFA_REQUIRED', 'Multi-factor authentication is required.', [
        { field: 'mfa', issue: principal.mfa },
      ]);
    }
    return true;
  }
}

/** Permission check (D-017). Runs after AuthGuard. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const required = this.reflector.getAllAndOverride<PermissionValue[] | undefined>(
      REQUIRED_PERMISSIONS,
      [context.getHandler(), context.getClass()],
    );
    const principal = context.switchToHttp().getRequest<AuthenticatedRequest>().principal;
    if (required?.length && (!principal || !required.every((p) => principal.permissions.has(p)))) {
      throw new ApiError(
        403,
        ErrorCode.FORBIDDEN,
        'You do not have permission to perform this action.',
      );
    }
    // After the permission check: someone without it is told so, not asked to confirm.
    const recent = this.reflector.getAllAndOverride<boolean>(RECENT_AUTH, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (recent && principal) assertRecentAuth(principal);
    return true;
  }
}
