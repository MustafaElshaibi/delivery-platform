/**
 * Granular permissions (D-017). Authorization checks permissions, never role names; roles are
 * only a grouping. Merchant-scoped permissions (catalog, store orders, …) are added with merchant
 * memberships in Phase 3 and are always combined with an ownership check.
 */
export const Permission = {
  USERS_READ: 'users.read',
  USERS_SUSPEND: 'users.suspend',
  /** Grant/revoke CUSTOMER/COURIER roles (courier onboarding, D-022 pending). */
  ROLES_ACCOUNT_MANAGE: 'roles.account.manage',
  /** Grant/revoke platform staff roles. SUPER_ADMIN only. */
  ROLES_PLATFORM_MANAGE: 'roles.platform.manage',
  AUDIT_READ: 'audit.read',
  /** Cities and service areas (T-GEO-001). Operations and SUPER_ADMIN (D-017c). */
  GEO_MANAGE: 'geo.manage',
  /** Manage one's OWN delivery addresses (customer accounts). */
  ADDRESSES_OWN: 'addresses.own',
} as const;

export type PermissionValue = (typeof Permission)[keyof typeof Permission];

/** Self-service capabilities of end-user accounts; not administrative, so not implied by SUPER_ADMIN. */
const ACCOUNT_PERMISSIONS: readonly PermissionValue[] = [Permission.ADDRESSES_OWN];

export const PLATFORM_ROLES = ['SUPER_ADMIN', 'OPS_ADMIN', 'FINANCE', 'SUPPORT'] as const;
export const ACCOUNT_ROLES = ['CUSTOMER', 'COURIER'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];
export type AccountRole = (typeof ACCOUNT_ROLES)[number];
export type Role = PlatformRole | AccountRole;

const ROLE_PERMISSIONS: Record<Role, readonly PermissionValue[]> = {
  SUPER_ADMIN: Object.values(Permission).filter((p) => !ACCOUNT_PERMISSIONS.includes(p)),
  OPS_ADMIN: [
    Permission.USERS_READ,
    Permission.USERS_SUSPEND,
    Permission.ROLES_ACCOUNT_MANAGE,
    Permission.AUDIT_READ,
    Permission.GEO_MANAGE,
  ],
  FINANCE: [Permission.USERS_READ, Permission.AUDIT_READ],
  SUPPORT: [Permission.USERS_READ],
  CUSTOMER: [Permission.ADDRESSES_OWN],
  COURIER: [],
};

export function permissionsFor(roles: readonly Role[]): Set<PermissionValue> {
  return new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role]));
}

export function isPlatformRole(role: Role): role is PlatformRole {
  return (PLATFORM_ROLES as readonly string[]).includes(role);
}

export function hasPlatformRole(roles: readonly Role[]): boolean {
  return roles.some(isPlatformRole);
}

/** The permission needed to grant or revoke `role` (privilege-escalation rule). */
export function permissionToManageRole(role: Role): PermissionValue {
  return isPlatformRole(role) ? Permission.ROLES_PLATFORM_MANAGE : Permission.ROLES_ACCOUNT_MANAGE;
}
