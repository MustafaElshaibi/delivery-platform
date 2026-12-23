import { DomainError } from '../../../common/errors/domain-error.js';
import type { PermissionValue, Role } from '../domain/permissions.js';
import type { ClientTypeValue } from '../domain/client-policy.js';

/**
 * MFA state of the current session:
 * - SATISFIED: MFA not required, or verified in this session;
 * - PENDING_VERIFICATION: the account has MFA enabled; the session must verify a code;
 * - ENROLLMENT_REQUIRED: no MFA where it is required: a platform staff account while
 *   ADMIN_MFA_REQUIRED=true, or a merchant owner on merchant web while
 *   MERCHANT_OWNER_MFA_REQUIRED=true (D-061a).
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
  /** The account has MFA AND this session verified it (owner rights need it, D-061a). */
  mfaVerified: boolean;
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
