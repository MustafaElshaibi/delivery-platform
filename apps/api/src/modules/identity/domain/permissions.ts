/**
 * Granular permissions (D-017). Authorization checks permissions, never role names; roles are
 * only a grouping. Merchant-scoped permissions (catalog, store orders, …) are added with merchant
 * memberships in Phase 3 and are always combined with an ownership check.
 */
export const Permission = {
  USERS_READ: 'users.read',
  USERS_SUSPEND: 'users.suspend',
  /** Remove another account's lost second factor (D-061c). SUPER_ADMIN only; needs step-up. */
  USERS_MFA_RESET: 'users.mfa_reset',
  /** Grant/revoke CUSTOMER/COURIER roles (courier onboarding, D-022 pending). */
  ROLES_ACCOUNT_MANAGE: 'roles.account.manage',
  /** Grant/revoke platform staff roles. SUPER_ADMIN only. */
  ROLES_PLATFORM_MANAGE: 'roles.platform.manage',
  AUDIT_READ: 'audit.read',
  /** Cities and service areas (T-GEO-001). Operations and SUPER_ADMIN (D-017c). */
  GEO_MANAGE: 'geo.manage',
  /**
   * Commercial activation and deactivation of countries and operating markets (D-004, D-017c,
   * session 28). SUPER_ADMIN only (every permission not granted to a role below is theirs alone).
   */
  MARKETS_ACTIVATE: 'markets.activate',
  /** Platform branding and its files (T-BRAND-001, T-STORAGE-001). SUPER_ADMIN only. */
  BRANDING_MANAGE: 'branding.manage',
  /** Map provider choice and activation (T-GEO-010). SUPER_ADMIN only: it can incur cost. */
  MAPS_MANAGE: 'maps.manage',
  /** SMS and email providers, their credentials and fallback chains (D-019). SUPER_ADMIN only. */
  COMMUNICATIONS_MANAGE: 'communications.manage',
  PAYMENTS_PROVIDERS_READ: 'payments.providers.read',
  ACCOUNTING_READ: 'accounting.read',
  /** Settlement runs and statements, read-only (ADR-0038). Finance and SUPER_ADMIN. */
  SETTLEMENTS_READ: 'settlements.read',
  /** Manual settlement run, submit and void a draft statement (step-up). Finance, SUPER_ADMIN. */
  SETTLEMENTS_PREPARE: 'settlements.prepare',
  /** Approve or return a submitted statement (step-up; never one's own). Finance, SUPER_ADMIN. */
  SETTLEMENTS_APPROVE: 'settlements.approve',
  /** Prepare and cancel payouts (step-up). Finance, SUPER_ADMIN. */
  PAYOUTS_PROPOSE: 'payouts.propose',
  /** Approve or reject a payout (step-up; never one's own). Finance, SUPER_ADMIN. */
  PAYOUTS_APPROVE: 'payouts.approve',
  /** Record a payout sent and its outcome; record and confirm collections (step-up). */
  PAYOUTS_EXECUTE: 'payouts.execute',
  /** Recheck a provider payout; propose and approve "not found" and returns (step-up; four eyes). */
  PAYOUTS_RECONCILE: 'payouts.reconcile',
  /** Propose, verify and retire payout destinations (step-up; verify never one's own). */
  PAYOUT_DESTINATIONS_MANAGE: 'payout_destinations.manage',
  /** Propose a ledger adjustment or manual reversal (step-up). Finance, SUPER_ADMIN. */
  LEDGER_ADJUSTMENTS_PROPOSE: 'ledger.adjustments.propose',
  /** Approve or reject a ledger adjustment (step-up; never one's own). Finance, SUPER_ADMIN. */
  LEDGER_ADJUSTMENTS_APPROVE: 'ledger.adjustments.approve',
  PAYMENTS_PROVIDERS_MANAGE: 'payments.providers.manage',
  /** Record office and courier cash (deposit, count, repayment, transfer; step-up). Finance. */
  OFFICE_CASH_RECORD: 'office_cash.record',
  /** Confirm or reject another person's office cash record (step-up; never one's own). Finance. */
  OFFICE_CASH_APPROVE: 'office_cash.approve',
  /** Payment, attempt and refund views and the refund proposal list (ADR-0036 §9.2). */
  PAYMENTS_READ: 'payments.read',
  /** Propose a manual refund (step-up; never decides one's own proposal). */
  REFUNDS_PROPOSE: 'refunds.propose',
  /** Approve or reject a manual refund proposal (step-up; a different person than the proposer). */
  REFUNDS_APPROVE: 'refunds.approve',
  /**
   * Record and decide the payment of a cash refund (handover or bank transfer, ADR-0036 §6.4;
   * step-up; nobody confirms what they recorded). Finance, SUPER_ADMIN.
   */
  REFUNDS_DISBURSE: 'refunds.disburse',
  /** Stop outgoing provider money (step-up; one person). Finance, Operations, SUPER_ADMIN. */
  PAYMENTS_OUTGOING_HOLD: 'payments.outgoing.hold',
  /** Propose and decide the release (step-up; two people). Finance, SUPER_ADMIN. */
  PAYMENTS_OUTGOING_RELEASE: 'payments.outgoing.release',
  /** Recheck reconciliation cases and propose or approve "not found" (step-up, four eyes). */
  PAYMENTS_RECONCILE: 'payments.reconcile',
  /** One's OWN support tickets, in the application they were opened from (T-SUPPORT-001). */
  SUPPORT_OWN: 'support.own',
  /** Read support tickets, internal notes included. */
  SUPPORT_READ: 'support.read',
  /** Open, answer, assign and move support tickets. No power over money, orders or roles. */
  SUPPORT_MANAGE: 'support.manage',
  /** Read every review, courier ratings included (T-REVIEW-001). */
  REVIEWS_READ: 'reviews.read',
  /** Hide and restore reviews, with a reason (audited). */
  REVIEWS_MODERATE: 'reviews.moderate',
  /** Manage one's OWN delivery addresses (customer accounts). */
  ADDRESSES_OWN: 'addresses.own',
  /** One's OWN cart, quotes and orders (customer accounts). */
  ORDERS_OWN: 'orders.own',
  /** Platform administration of merchant organisations, branches and owner invitations (D-022). */
  MERCHANTS_MANAGE: 'merchants.manage',
  /** Home banners per market (T-CONTENT-001). Operations and SUPER_ADMIN. */
  BANNERS_MANAGE: 'banners.manage',
  /** Store types and where they are offered (D-068). Operations and SUPER_ADMIN. */
  STORE_TYPES_MANAGE: 'store_types.manage',
  /**
   * Entry to the merchant portal API. Grants NO data access by itself: every merchant endpoint
   * checks the caller's membership, branch scope and capability (ADR-0011).
   */
  MERCHANT_PORTAL: 'merchant.portal',
  /**
   * Versioned delivery-fee and commission rules (T-PRICING-003, D-011). Finance and SUPER_ADMIN
   * (engineering choice, reversible; recorded in docs/open-decisions.md).
   */
  PRICING_MANAGE: 'pricing.manage',
  /** Courier applications, approval and suspension (D-022). Operations and SUPER_ADMIN. */
  COURIERS_MANAGE: 'couriers.manage',
  /** Courier work: availability, location, offers and own deliveries (approved couriers). */
  COURIER_WORK: 'courier.work',
  /** Delivery oversight: escalations and failed-delivery incidents (D-009). Operations, Support. */
  DELIVERIES_MANAGE: 'deliveries.manage',
  /** Read compensation proposals (T-DELIVERY-014). Operations, Finance, Support. */
  COMPENSATION_READ: 'compensation.read',
  /** Propose, approve and reject compensation (never one's own proposal). Finance. */
  COMPENSATION_MANAGE: 'compensation.manage',
  /** Read courier pay additions: waiting, failed-delivery, return-trip pay and bonuses (T-DELIVERY-012). */
  COURIER_PAY_READ: 'courier.pay.read',
  /** Propose, approve and reject manual courier bonuses and adjustments (never one's own). Finance. */
  COURIER_PAY_MANAGE: 'courier.pay.manage',
  /** Read business policies and their history (DC-001, ADR-0012). Staff. */
  POLICIES_READ: 'policies.read',
  /** Operational policies: dispatch, orders, customers, invitations. Operations and SUPER_ADMIN. */
  POLICIES_OPERATIONS_MANAGE: 'policies.operations.manage',
  /** Financial policies: cash limits, payouts, compensation. Finance and SUPER_ADMIN. */
  POLICIES_FINANCE_MANAGE: 'policies.finance.manage',
  /** A courier's cash in hand, handovers and limit (D-012). Operations, Finance, Support. */
  COURIER_CASH_READ: 'courier_cash.read',
  /** Record cash a courier handed in (D-012). Finance and SUPER_ADMIN. */
  COURIER_CASH_RECORD: 'courier_cash.record',
  /** The order monitor: any order, with its customer contact (viewing one is audited, D-023). */
  ORDERS_READ: 'orders.read',
  /**
   * Business figures of a market: sales, best stores and products, delivery times and couriers
   * by name (T-WEB-020). Operations, Finance and SUPER_ADMIN; not Support, whose work does not
   * need them.
   */
  INSIGHTS_READ: 'insights.read',
  /** Lift a customer's no-show block on cash orders after review (D-021). Operations. */
  CASH_BLOCK_LIFT: 'customers.cash_block.lift',
  /** Cancel an order before pickup, also after the store accepted it (D-007). */
  ORDERS_CANCEL: 'orders.cancel',
  /** Data Retention: periods, dry runs, runs and legal holds (D-023). Operations, SUPER_ADMIN. */
  RETENTION_READ: 'retention.read',
  /** Change retention periods; place and release legal holds. SUPER_ADMIN only. */
  RETENTION_MANAGE: 'retention.manage',
  /** Inspect and retry failed integration events. Operations and SUPER_ADMIN. */
  FAILED_JOBS: 'operations.failed_jobs',
  /** Platform promo codes and their use (ADR-0048). Operations, Finance, SUPER_ADMIN. */
  PROMOTIONS_READ: 'promotions.read',
  /** Draft, pause and end platform promo codes. Operations and SUPER_ADMIN. */
  PROMOTIONS_MANAGE: 'promotions.manage',
  /** Activate or resume a code and raise its budget (step-up). Finance and SUPER_ADMIN. */
  PROMOTIONS_APPROVE: 'promotions.approve',
  /** See notification templates, the registry of keys and variables, and previews (T-NOTIFY-002). */
  NOTIFICATION_TEMPLATES_READ: 'notifications.templates.read',
  /** Write template drafts and record WhatsApp approvals. Operations and SUPER_ADMIN. */
  NOTIFICATION_TEMPLATES_MANAGE: 'notifications.templates.manage',
  /** Publish, archive and roll back templates; needs step-up. SUPER_ADMIN only. */
  NOTIFICATION_TEMPLATES_PUBLISH: 'notifications.templates.publish',
} as const;

export type PermissionValue = (typeof Permission)[keyof typeof Permission];

/** Self-service capabilities of end-user accounts; not administrative, so not implied by SUPER_ADMIN. */
const ACCOUNT_PERMISSIONS: readonly PermissionValue[] = [
  Permission.ADDRESSES_OWN,
  Permission.ORDERS_OWN,
  Permission.COURIER_WORK,
  Permission.MERCHANT_PORTAL,
  Permission.SUPPORT_OWN,
];

export const PLATFORM_ROLES = ['SUPER_ADMIN', 'OPS_ADMIN', 'FINANCE', 'SUPPORT'] as const;
export const ACCOUNT_ROLES = ['CUSTOMER', 'COURIER'] as const;
/** Derived from other records (merchant memberships); never granted through the role endpoints. */
export const DERIVED_ROLES = ['MERCHANT'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];
export type AccountRole = (typeof ACCOUNT_ROLES)[number];
export type DerivedRole = (typeof DERIVED_ROLES)[number];
export type Role = PlatformRole | AccountRole | DerivedRole;

const ROLE_PERMISSIONS: Record<Role, readonly PermissionValue[]> = {
  SUPER_ADMIN: Object.values(Permission).filter((p) => !ACCOUNT_PERMISSIONS.includes(p)),
  OPS_ADMIN: [
    Permission.FAILED_JOBS,
    Permission.PROMOTIONS_READ,
    Permission.PROMOTIONS_MANAGE,
    Permission.NOTIFICATION_TEMPLATES_READ,
    Permission.NOTIFICATION_TEMPLATES_MANAGE,
    Permission.USERS_READ,
    Permission.USERS_SUSPEND,
    Permission.ROLES_ACCOUNT_MANAGE,
    Permission.AUDIT_READ,
    Permission.GEO_MANAGE,
    Permission.MERCHANTS_MANAGE,
    Permission.STORE_TYPES_MANAGE,
    Permission.BANNERS_MANAGE,
    Permission.COURIERS_MANAGE,
    Permission.DELIVERIES_MANAGE,
    Permission.POLICIES_READ,
    Permission.POLICIES_OPERATIONS_MANAGE,
    Permission.COURIER_CASH_READ,
    Permission.ORDERS_READ,
    Permission.INSIGHTS_READ,
    Permission.ORDERS_CANCEL,
    Permission.PAYMENTS_READ,
    Permission.PAYMENTS_OUTGOING_HOLD,
    Permission.CASH_BLOCK_LIFT,
    Permission.COMPENSATION_READ,
    Permission.COURIER_PAY_READ,
    Permission.RETENTION_READ,
    Permission.SUPPORT_READ,
    Permission.SUPPORT_MANAGE,
    Permission.REVIEWS_READ,
    Permission.REVIEWS_MODERATE,
  ],
  FINANCE: [
    Permission.ACCOUNTING_READ,
    Permission.PROMOTIONS_READ,
    Permission.PROMOTIONS_APPROVE,
    Permission.SETTLEMENTS_READ,
    Permission.SETTLEMENTS_PREPARE,
    Permission.SETTLEMENTS_APPROVE,
    Permission.PAYOUTS_PROPOSE,
    Permission.PAYOUTS_APPROVE,
    Permission.PAYOUTS_EXECUTE,
    Permission.PAYOUTS_RECONCILE,
    Permission.PAYOUT_DESTINATIONS_MANAGE,
    Permission.LEDGER_ADJUSTMENTS_PROPOSE,
    Permission.LEDGER_ADJUSTMENTS_APPROVE,
    Permission.PAYMENTS_PROVIDERS_READ,
    Permission.PAYMENTS_PROVIDERS_MANAGE,
    Permission.OFFICE_CASH_RECORD,
    Permission.OFFICE_CASH_APPROVE,
    Permission.PAYMENTS_READ,
    Permission.REFUNDS_PROPOSE,
    Permission.REFUNDS_APPROVE,
    Permission.REFUNDS_DISBURSE,
    Permission.PAYMENTS_RECONCILE,
    Permission.PAYMENTS_OUTGOING_HOLD,
    Permission.PAYMENTS_OUTGOING_RELEASE,
    Permission.USERS_READ,
    Permission.AUDIT_READ,
    Permission.PRICING_MANAGE,
    Permission.POLICIES_READ,
    Permission.POLICIES_FINANCE_MANAGE,
    Permission.COURIER_CASH_READ,
    Permission.COURIER_CASH_RECORD,
    Permission.ORDERS_READ,
    Permission.INSIGHTS_READ,
    Permission.COMPENSATION_READ,
    Permission.COMPENSATION_MANAGE,
    Permission.COURIER_PAY_READ,
    Permission.COURIER_PAY_MANAGE,
    Permission.SUPPORT_READ,
  ],
  SUPPORT: [
    Permission.PAYMENTS_READ,
    Permission.REFUNDS_PROPOSE,
    Permission.USERS_READ,
    Permission.DELIVERIES_MANAGE,
    Permission.POLICIES_READ,
    Permission.COURIER_CASH_READ,
    Permission.ORDERS_READ,
    Permission.ORDERS_CANCEL,
    Permission.COMPENSATION_READ,
    Permission.COURIER_PAY_READ,
    Permission.SUPPORT_READ,
    Permission.SUPPORT_MANAGE,
    Permission.REVIEWS_READ,
    Permission.REVIEWS_MODERATE,
  ],
  CUSTOMER: [Permission.ADDRESSES_OWN, Permission.ORDERS_OWN, Permission.SUPPORT_OWN],
  COURIER: [Permission.COURIER_WORK, Permission.SUPPORT_OWN],
  MERCHANT: [Permission.MERCHANT_PORTAL, Permission.SUPPORT_OWN],
};

export function permissionsFor(roles: readonly Role[]): Set<PermissionValue> {
  return new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role]));
}

export type SessionClient = 'CUSTOMER_APP' | 'COURIER_APP' | 'MERCHANT_WEB' | 'ADMIN_WEB';

/**
 * DC-002: what each application may do, whatever else the account can do elsewhere. A
 * customer-app session never gets courier work because the account is also a courier; an admin
 * session never gets customer or courier self-service. The client is bound to the session at
 * sign-in (after mayUseClient) and kept by refresh, so a session can never widen.
 */
const CLIENT_PERMISSIONS: Record<SessionClient, (p: PermissionValue) => boolean> = {
  CUSTOMER_APP: (p) =>
    p === Permission.ADDRESSES_OWN || p === Permission.ORDERS_OWN || p === Permission.SUPPORT_OWN,
  COURIER_APP: (p) => p === Permission.COURIER_WORK || p === Permission.SUPPORT_OWN,
  MERCHANT_WEB: (p) => p === Permission.MERCHANT_PORTAL || p === Permission.SUPPORT_OWN,
  ADMIN_WEB: (p) => !ACCOUNT_PERMISSIONS.includes(p),
};

/** The permissions of one session: the account's roles, limited to the session's application. */
export function permissionsForSession(
  roles: readonly Role[],
  client: SessionClient,
): Set<PermissionValue> {
  return new Set([...permissionsFor(roles)].filter(CLIENT_PERMISSIONS[client]));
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
