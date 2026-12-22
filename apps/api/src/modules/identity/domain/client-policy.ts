import type { Role } from './permissions.js';
import { hasPlatformRole } from './permissions.js';

export type ClientTypeValue = 'CUSTOMER_APP' | 'COURIER_APP' | 'MERCHANT_WEB' | 'ADMIN_WEB';

/** Which identifier each client logs in with (D-002). */
export function loginIdentifierKind(client: ClientTypeValue): 'phone' | 'email' {
  return client === 'CUSTOMER_APP' || client === 'COURIER_APP' ? 'phone' : 'email';
}

/**
 * Whether an account holds a role that a client serves: asked to open a session, and again by
 * whatever must notice that the role was taken away since. Decide from roles, never from whether
 * the session has any permission: some (support.own) are shared between applications. Merchant web
 * requires the derived MERCHANT role, which exists only while the account has an active merchant
 * membership (ADR-0011).
 */
export function mayUseClient(client: ClientTypeValue, roles: readonly Role[]): boolean {
  switch (client) {
    case 'CUSTOMER_APP':
      return roles.includes('CUSTOMER');
    case 'COURIER_APP':
      return roles.includes('COURIER');
    case 'ADMIN_WEB':
      return hasPlatformRole(roles);
    case 'MERCHANT_WEB':
      return roles.includes('MERCHANT');
  }
}

/**
 * Login lockout after repeated failures: progressive, capped, so an attacker cannot lock a
 * victim out for long (account-level, stored in PostgreSQL — works even if Redis is down).
 */
export const LOGIN_FAILURES_BEFORE_LOCK = 5;
export const LOGIN_MAX_LOCK_MINUTES = 60;

export function lockMinutesAfter(failedCount: number): number {
  if (failedCount < LOGIN_FAILURES_BEFORE_LOCK) return 0;
  return Math.min(2 ** (failedCount - LOGIN_FAILURES_BEFORE_LOCK), LOGIN_MAX_LOCK_MINUTES);
}
