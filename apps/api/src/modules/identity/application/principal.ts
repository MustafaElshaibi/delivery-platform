import { DomainError } from '../../../common/errors/domain-error.js';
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
  /** Whether identity was proved recently enough for sensitive actions (T-AUTH-018). */
  recentAuth: boolean;
  /** How this account proves itself again. */
  stepUpMethod: 'totp' | 'password';
}

/** Request metadata recorded with sessions and audit entries. */
export interface RequestContext {
  requestId?: string | null;
  userAgent?: string | null;
}

/** Refuses a sensitive action unless identity was proved recently (T-AUTH-018, D-002c). */
export function assertRecentAuth(principal: Principal): void {
  if (principal.recentAuth) return;
  throw new DomainError(
    'FORBIDDEN',
    'RECENT_AUTH_REQUIRED',
    'Confirm it is you before doing this.',
    [{ field: 'method', issue: principal.stepUpMethod }],
  );
}
