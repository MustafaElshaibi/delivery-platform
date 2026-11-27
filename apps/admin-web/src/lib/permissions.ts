/**
 * UI helpers only. Permissions come from the API (`GET /me` → `permissions`, computed on the
 * server), so the console never re-implements the role → permission mapping. Hiding a control is
 * UX; the API enforces every action.
 */
export function hasPermission(profile: { permissions: string[] }, permission: string): boolean {
  return profile.permissions.includes(permission);
}

/** Platform roles staff can be created with, least powerful first (labels: `t.roleHelp`). */
export const PLATFORM_ROLES = ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'] as const;
