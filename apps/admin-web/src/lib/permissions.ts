/**
 * UI helpers only. Permissions come from the API (`GET /me` → `permissions`, computed on the
 * server), so the console never re-implements the role → permission mapping. Hiding a control is
 * UX; the API enforces every action.
 */
export function hasPermission(profile: { permissions: string[] }, permission: string): boolean {
  return profile.permissions.includes(permission);
}

export const PLATFORM_ROLE_OPTIONS = [
  { value: 'SUPPORT', label: 'Support — read accounts, handle tickets' },
  { value: 'FINANCE', label: 'Finance — payments, refunds, settlements' },
  { value: 'OPS_ADMIN', label: 'Operations — merchants, couriers, dispatch' },
  { value: 'SUPER_ADMIN', label: 'Super administrator — everything, incl. staff' },
] as const;

export const ROLE_LABELS: Record<string, string> = {
  CUSTOMER: 'Customer',
  COURIER: 'Courier',
  SUPPORT: 'Support',
  FINANCE: 'Finance',
  OPS_ADMIN: 'Operations',
  SUPER_ADMIN: 'Super administrator',
};
