import type { PermissionValue, Role } from '../domain/permissions.js';
import type { ClientTypeValue } from '../domain/client-policy.js';

/**
 * MFA state of the current session:
 * - SATISFIED: MFA not required, or verified in this session;
 * - PENDING_VERIFICATION: the account has MFA enabled; the session must verify a code;
 * - ENROLLMENT_REQUIRED: a platform staff account without MFA while ADMIN_MFA_REQUIRED=true.
 * Only routes marked @AllowMfaPending() are reachable unless SATISFIED.
 */
export type MfaState = 'SATISFIED' | 'PENDING_VERIFICATION' | 'ENROLLMENT_REQUIRED';

/** The authenticated caller, rebuilt from PostgreSQL on every request (no stale cache). */
export interface Principal {
  userId: string;
  sessionId: string;
  clientType: ClientTypeValue;
  roles: Role[];
  permissions: ReadonlySet<PermissionValue>;
  mfa: MfaState;
}

/** Request metadata recorded with sessions and audit entries. */
export interface RequestContext {
  requestId?: string | null;
  userAgent?: string | null;
}
