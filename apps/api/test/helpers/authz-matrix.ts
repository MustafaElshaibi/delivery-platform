/**
 * The authorization contract of every authenticated route (T-SEC-001, docs/authorization.md),
 * written out by hand on purpose: it does not import the role table or the decorators, so a
 * changed permission, a new route or a widened role fails authorization-routes.int-spec.ts.
 */

export type Persona =
  'CUSTOMER' | 'COURIER' | 'MERCHANT' | 'SUPPORT' | 'FINANCE' | 'OPS_ADMIN' | 'SUPER_ADMIN';

export const PERSONAS: Persona[] = [
  'CUSTOMER',
  'COURIER',
  'MERCHANT',
  'SUPPORT',
  'FINANCE',
  'OPS_ADMIN',
  'SUPER_ADMIN',
];

/** Which personas (each signed in to their own application) hold each permission. */
export const HOLDERS: Record<string, Persona[]> = {
  'addresses.own': ['CUSTOMER'],
  'orders.own': ['CUSTOMER'],
  'courier.work': ['COURIER'],
  'merchant.portal': ['MERCHANT'],
  'audit.read': ['FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'support.own': ['CUSTOMER', 'COURIER', 'MERCHANT'],
  'support.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'support.manage': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'reviews.read': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'reviews.moderate': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'communications.manage': ['SUPER_ADMIN'],
  'payments.providers.read': ['FINANCE', 'SUPER_ADMIN'],
  'accounting.read': ['FINANCE', 'SUPER_ADMIN'],
  'settlements.read': ['FINANCE', 'SUPER_ADMIN'],
  'settlements.prepare': ['FINANCE', 'SUPER_ADMIN'],
  'settlements.approve': ['FINANCE', 'SUPER_ADMIN'],
  'payouts.propose': ['FINANCE', 'SUPER_ADMIN'],
  'payouts.approve': ['FINANCE', 'SUPER_ADMIN'],
  'payouts.execute': ['FINANCE', 'SUPER_ADMIN'],
  'payouts.reconcile': ['FINANCE', 'SUPER_ADMIN'],
  'payout_destinations.manage': ['FINANCE', 'SUPER_ADMIN'],
  'ledger.adjustments.propose': ['FINANCE', 'SUPER_ADMIN'],
  'ledger.adjustments.approve': ['FINANCE', 'SUPER_ADMIN'],
  'payments.providers.manage': ['FINANCE', 'SUPER_ADMIN'],
  'payments.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'refunds.propose': ['SUPPORT', 'FINANCE', 'SUPER_ADMIN'],
  'refunds.approve': ['FINANCE', 'SUPER_ADMIN'],
  'refunds.disburse': ['FINANCE', 'SUPER_ADMIN'],
  'payments.reconcile': ['FINANCE', 'SUPER_ADMIN'],
  'compensation.manage': ['FINANCE', 'SUPER_ADMIN'],
  'compensation.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier.pay.manage': ['FINANCE', 'SUPER_ADMIN'],
  'courier.pay.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier_cash.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier_cash.read+deliveries.manage': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier_cash.record': ['FINANCE', 'SUPER_ADMIN'],
  'couriers.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'customers.cash_block.lift': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'deliveries.manage': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'geo.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'merchants.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'orders.cancel': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'orders.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'orders.read+users.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'policies.finance.manage': ['FINANCE', 'SUPER_ADMIN'],
  'policies.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'pricing.manage': ['FINANCE', 'SUPER_ADMIN'],
  'retention.manage': ['SUPER_ADMIN'],
  'retention.read': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'operations.failed_jobs': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'notifications.templates.read': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'notifications.templates.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'notifications.templates.publish': ['SUPER_ADMIN'],
  'roles.platform.manage': ['SUPER_ADMIN'],
  'users.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'users.suspend': ['OPS_ADMIN', 'SUPER_ADMIN'],
};

const lines = (block: string) =>
  block
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * Route → required permission. `-` means a session is enough and the SERVICE decides (own data,
 * or a permission that depends on the request body).
 */
export const ROUTES: Record<string, string[]> = {
  'operations.failed_jobs': lines(`
    GET /admin/failed-jobs
    GET /admin/failed-jobs/:jobId
    POST /admin/failed-jobs/:jobId/retry
  `),
  'notifications.templates.read': lines(`
    GET /admin/notification-templates/catalog
    GET /admin/notification-templates
    GET /admin/notification-templates/:id
    POST /admin/notification-templates/preview
  `),
  'notifications.templates.manage': lines(`
    PUT /admin/notification-templates/draft
    PUT /admin/notification-templates/:id/versions/:version/whatsapp-approval
  `),
  'notifications.templates.publish': lines(`
    POST /admin/notification-templates/:id/versions/:version/publish
    POST /admin/notification-templates/:id/versions/:version/archive
    POST /admin/notification-templates/:id/versions/:version/rollback
  `),
  '-': lines(`
    GET /me
    PATCH /me
    GET /me/sessions
    DELETE /me/sessions/:sessionId
    POST /me/password
    POST /me/phone/verification
    POST /me/phone/change
    POST /me/email/verification
    POST /me/email/change
    POST /me/verifications/:challengeId/confirm
    POST /me/mfa/totp/enroll
    POST /me/mfa/totp/activate
    GET /me/courier-application
    POST /me/courier-application
    GET /me/notifications
    GET /me/notifications/unread-count
    POST /me/notifications/read-all
    POST /me/notifications/:notificationId/read
    GET /me/device-tokens
    POST /me/device-tokens
    PUT /me/device-tokens/:deviceTokenId
    DELETE /me/device-tokens/:deviceTokenId
    POST /me/merchant-invitations/accept
    POST /auth/logout
    POST /auth/mfa/verify
    POST /auth/step-up
    POST /realtime/tickets
    POST /files/uploads
    POST /files/:fileId/complete
    GET /files/:fileId
    DELETE /files/:fileId
    POST /admin/users/:userId/roles
    DELETE /admin/users/:userId/roles/:role
  `),
  'addresses.own': lines(`
    GET /me/addresses
    POST /me/addresses
    GET /me/addresses/:addressId
    PATCH /me/addresses/:addressId
    DELETE /me/addresses/:addressId
    POST /me/addresses/:addressId/default
  `),
  'orders.own': lines(`
    GET /cart
    DELETE /cart
    POST /cart/items
    PATCH /cart/items/:itemId
    DELETE /cart/items/:itemId
    POST /checkout/quote
    GET /checkout/quotes/:quoteId
    GET /orders
    POST /orders
    GET /orders/:orderId
    GET /orders/:orderId/status-history
    GET /orders/:orderId/review
    PUT /orders/:orderId/review
    POST /orders/:orderId/cancel
    POST /orders/:orderId/amendment/approve
    POST /orders/:orderId/amendment/decline
    POST /orders/:orderId/payment/checkout-session
    GET /orders/:orderId/payment
    GET /orders/:orderId/delivery-pin
    POST /orders/:orderId/delivery-pin
  `),
  'merchant.portal': lines(`
    GET /merchant/memberships
    GET /merchant/stores/:storeId
    PATCH /merchant/stores/:storeId
    GET /merchant/stores/:storeId/coverage
    POST /merchant/stores/:storeId/status
    PUT /merchant/stores/:storeId/hours
    POST /merchant/stores/:storeId/closures
    DELETE /merchant/stores/:storeId/closures/:closureId
    PUT /merchant/stores/:storeId/busy
    GET /merchant/stores/:storeId/catalog
    POST /merchant/stores/:storeId/categories
    PATCH /merchant/stores/:storeId/categories/:categoryId
    POST /merchant/stores/:storeId/products
    PATCH /merchant/stores/:storeId/products/:productId
    DELETE /merchant/stores/:storeId/products/:productId
    PUT /merchant/stores/:storeId/products/:productId/availability
    GET /merchant/stores/:storeId/inventory
    POST /merchant/stores/:storeId/inventory/:itemId/adjust
    GET /merchant/stores/:storeId/reviews
    GET /merchant/merchants/:merchantId/settlements
    GET /merchant/merchants/:merchantId/settlements/:statementId
    GET /merchant/merchants/:merchantId/members
    POST /merchant/merchants/:merchantId/invitations
    DELETE /merchant/merchants/:merchantId/members/:memberId
    GET /merchant/merchants/:merchantId/documents
    POST /merchant/merchants/:merchantId/documents
    GET /merchant/merchants/:merchantId/documents/:documentId/download
    GET /merchant/orders
    GET /merchant/orders/:orderId
    POST /merchant/orders/:orderId/accept
    POST /merchant/orders/:orderId/unavailable-items
    POST /merchant/orders/:orderId/reject
    POST /merchant/orders/:orderId/start-preparing
    POST /merchant/orders/:orderId/ready
    POST /merchant/orders/:orderId/confirm-return
  `),
  'courier.work': lines(`
    GET /courier/me
    PUT /courier/me/availability
    POST /courier/me/location
    GET /courier/earnings
    GET /courier/earnings/statements
    GET /courier/earnings/statements/:statementId
    GET /courier/offers/current
    POST /courier/offers/:offerId/accept
    POST /courier/offers/:offerId/decline
    GET /courier/deliveries/current
    POST /courier/deliveries/:deliveryId/arrived
    POST /courier/deliveries/:deliveryId/picked-up
    POST /courier/deliveries/:deliveryId/departed
    POST /courier/deliveries/:deliveryId/delivered
    POST /courier/deliveries/:deliveryId/failed
    POST /courier/deliveries/:deliveryId/release
  `),
  'audit.read': ['GET /admin/system/storage', 'GET /admin/audit-logs'],
  'support.own': lines(`
    POST /support/tickets
    GET /support/tickets
    GET /support/tickets/:ticketId
    POST /support/tickets/:ticketId/messages
  `),
  'reviews.read': ['GET /admin/reviews'],
  'reviews.moderate': lines(`
    POST /admin/reviews/:reviewId/hide
    POST /admin/reviews/:reviewId/restore
  `),
  'support.read': lines(`
    GET /admin/support/tickets
    GET /admin/support/tickets/:ticketId
  `),
  'support.manage': lines(`
    POST /admin/support/tickets
    POST /admin/support/tickets/:ticketId/messages
    POST /admin/support/tickets/:ticketId/assign
    POST /admin/support/tickets/:ticketId/priority
    POST /admin/support/tickets/:ticketId/status
  `),
  'communications.manage': lines(`
    GET /admin/communications
    POST /admin/communications/providers
    PATCH /admin/communications/providers/:id
    PUT /admin/communications/routes
    POST /admin/communications/operators
    DELETE /admin/communications/operators/:id
    POST /admin/communications/test-send
  `),
  'payments.providers.read': lines(`
    GET /admin/payment-providers
  `),
  'settlements.read': lines(`
    GET /admin/settlements/reports/payouts
    GET /admin/settlements/reports/payouts.csv
    GET /admin/settlements/reports/in-flight
    GET /admin/settlements/runs
    GET /admin/settlements/statements
    GET /admin/settlements/statements/:statementId
    GET /admin/settlements/statements/:statementId/lines
    GET /admin/settlements/statements/:statementId/lines.csv
    GET /admin/settlements/payouts
    GET /admin/settlements/payouts/:payoutId
    GET /admin/settlements/destinations
    GET /admin/settlements/collections
  `),
  'payouts.propose': lines(`
    POST /admin/settlements/payouts
    POST /admin/settlements/payouts/:payoutId/cancel
  `),
  'payouts.approve': lines(`
    POST /admin/settlements/payouts/:payoutId/approve
    POST /admin/settlements/payouts/:payoutId/reject
    POST /admin/settlements/payouts/:payoutId/cancel-unsent
  `),
  'payouts.execute': lines(`
    POST /admin/settlements/payouts/:payoutId/mark-sent
    POST /admin/settlements/payouts/:payoutId/confirm
    POST /admin/settlements/payouts/:payoutId/report-failed
    POST /admin/settlements/payouts/:payoutId/report-unknown
    POST /admin/settlements/payouts/:payoutId/execute
    POST /admin/settlements/payouts/:payoutId/fee
    POST /admin/settlements/collections
    POST /admin/settlements/collections/:collectionId/confirm
    POST /admin/settlements/collections/:collectionId/reject
  `),
  'payouts.reconcile': lines(`
    POST /admin/settlements/payouts/:payoutId/recheck
    POST /admin/settlements/payouts/:payoutId/not-found/propose
    POST /admin/settlements/payouts/:payoutId/not-found/approve
    POST /admin/settlements/payouts/:payoutId/return/propose
    POST /admin/settlements/payouts/:payoutId/return/approve
    GET /admin/settlements/payouts/:payoutId/return-evidence
  `),
  'payout_destinations.manage': lines(`
    POST /admin/settlements/destinations
    POST /admin/settlements/destinations/:destinationId/verify
    POST /admin/settlements/destinations/:destinationId/reject
    POST /admin/settlements/destinations/:destinationId/retire
  `),
  'settlements.prepare': lines(`
    POST /admin/settlements/runs
    POST /admin/settlements/statements/:statementId/submit
    POST /admin/settlements/statements/:statementId/void
  `),
  'settlements.approve': lines(`
    POST /admin/settlements/statements/:statementId/approve
    POST /admin/settlements/statements/:statementId/return
  `),
  'ledger.adjustments.propose': lines(`
    POST /admin/ledger/adjustments
  `),
  'ledger.adjustments.approve': lines(`
    POST /admin/ledger/adjustments/:adjustmentId/approve
    POST /admin/ledger/adjustments/:adjustmentId/reject
  `),
  'accounting.read': lines(`
    GET /admin/accounting/ledger-reports/movements
    GET /admin/accounting/ledger-reports/movements.csv
    GET /admin/accounting/ledger-reports/income-summary
    GET /admin/accounting/ledger-reports/income-summary.csv
    GET /admin/accounting/ledger-reports/financial-position
    GET /admin/accounting/ledger-reports/financial-position.csv
    GET /admin/ledger/adjustments
    GET /admin/ledger/adjustments/:adjustmentId
    GET /admin/accounting/posting-rules
    GET /admin/accounting/trial-balance
    GET /admin/accounting/general-ledger.csv
    GET /admin/accounting/ledger-reports/account-statement
    GET /admin/accounting/ledger-reports/account-statement.csv
    GET /admin/accounting/ledger-reports/merchants/:merchantId/statement
    GET /admin/accounting/ledger-reports/merchants/:merchantId/statement.csv
    GET /admin/accounting/ledger-reports/couriers/:courierId/statement
    GET /admin/accounting/ledger-reports/couriers/:courierId/statement.csv
    GET /admin/accounting/ledger-reports/balances/:kind
    GET /admin/accounting/ledger-reports/balances/:kind/export.csv
    GET /admin/accounting/ledger-reports/suspense
    GET /admin/accounting/ledger-reports/suspense.csv
  `),
  'payments.providers.manage': lines(`
    POST /admin/payment-providers
    PATCH /admin/payment-providers/:id
    PUT /admin/payment-providers/routes
    POST /admin/payment-providers/:id/test-connection
  `),
  'payments.read': lines(`
    GET /admin/cash-refunds
    GET /admin/refund-requests
    GET /admin/payment-cases
    GET /admin/payment-cases/:id
  `),
  'payments.reconcile': lines(`
    POST /admin/payment-cases/:id/recheck
    POST /admin/payment-cases/:id/propose-resolution
    POST /admin/payment-cases/:id/approve-resolution
    POST /admin/payment-cases/:id/reject-resolution
  `),
  'refunds.propose': lines(`
    POST /admin/orders/:orderId/cash-refund-requests
    POST /admin/orders/:orderId/refund-requests
    POST /admin/refund-requests/:id/cancel
  `),
  'refunds.approve': lines(`
    POST /admin/refund-requests/:id/approve
    POST /admin/refund-requests/:id/reject
  `),
  'refunds.disburse': lines(`
    GET /admin/refund-disbursements/:id/evidence
    POST /admin/refunds/:refundId/disbursement
    POST /admin/refund-disbursements/:id/confirm
    POST /admin/refund-disbursements/:id/reject
  `),
  'compensation.read': lines(`
    GET /admin/compensation-candidates
    GET /admin/compensation-proposals
  `),
  'compensation.manage': lines(`
    POST /admin/delivery-incidents/:incidentId/compensation-proposals
    POST /admin/compensation-proposals/:id/approve
    POST /admin/compensation-proposals/:id/reject
  `),
  'courier.pay.read': ['GET /admin/courier-pay-additions'],
  'courier.pay.manage': lines(`
    POST /admin/deliveries/:deliveryId/courier-pay-additions
    POST /admin/courier-pay-additions/:id/approve
    POST /admin/courier-pay-additions/:id/reject
  `),
  'courier_cash.read': lines(`
    GET /admin/couriers/:courierId/cash
    GET /admin/cash-discrepancies
    GET /admin/cash-reconciliation
    GET /admin/cash-reconciliation/days
  `),
  'courier_cash.read+deliveries.manage': lines(`
    GET /admin/directory/couriers
    GET /admin/directory/couriers/options
    GET /admin/directory/couriers/:courierId
  `),
  'courier_cash.record': lines(`
    POST /admin/couriers/:courierId/cash/handovers
    POST /admin/couriers/:courierId/cash/close
    POST /admin/cash-discrepancies/:id/propose
    POST /admin/cash-discrepancies/:id/approve
    POST /admin/cash-discrepancies/:id/reject
  `),
  'couriers.manage': lines(`
    GET /admin/couriers
    GET /admin/couriers/:courierId
    POST /admin/couriers/:courierId/approve
    POST /admin/couriers/:courierId/reject
    POST /admin/couriers/:courierId/suspend
    POST /admin/couriers/:courierId/reinstate
  `),
  'customers.cash_block.lift': ['POST /admin/customers/:customerId/cash-block/lift'],
  'deliveries.manage': lines(`
    GET /admin/deliveries/handover-pending
    GET /admin/deliveries/escalated
    POST /admin/deliveries/:deliveryId/handover-confirmation
    GET /admin/deliveries/:deliveryId/assignable-couriers
    POST /admin/deliveries/:deliveryId/assign
    POST /admin/deliveries/:deliveryId/reassign
    GET /admin/deliveries/:deliveryId/custody-transfers
    GET /admin/delivery-incidents
    POST /admin/delivery-incidents/:incidentId/resolve
  `),
  'geo.manage': lines(`
    GET /admin/geo/countries
    POST /admin/geo/countries
    PATCH /admin/geo/countries/:code
    GET /admin/geo/countries/:code/regions
    POST /admin/geo/countries/:code/regions
    PATCH /admin/geo/regions/:regionId
    GET /admin/geo/markets
    POST /admin/geo/markets
    GET /admin/geo/markets/:marketId/readiness
    PATCH /admin/geo/markets/:marketId
    GET /admin/geo/cities
    POST /admin/geo/cities
    PATCH /admin/geo/cities/:cityId
    GET /admin/geo/cities/:cityId/service-areas
    POST /admin/geo/cities/:cityId/service-areas
    PATCH /admin/geo/service-areas/:areaId
  `),
  'merchants.manage': lines(`
    GET /admin/merchants
    POST /admin/merchants
    GET /admin/merchants/:merchantId
    POST /admin/merchants/:merchantId/status
    POST /admin/merchants/:merchantId/stores
    PATCH /admin/stores/:storeId/admin-settings
    PATCH /admin/stores/:storeId/inventory-mode
    GET /admin/stores/:storeId/coverage
    PUT /admin/stores/:storeId/coverage
    POST /admin/stores/:storeId/suspension
    POST /admin/merchants/:merchantId/invitations
    DELETE /admin/merchants/:merchantId/members/:memberId
    GET /admin/merchants/:merchantId/documents
    POST /admin/merchants/:merchantId/documents
    GET /admin/merchants/:merchantId/documents/:documentId/download
    POST /admin/merchants/:merchantId/documents/:documentId/review
  `),
  'orders.read': ['GET /admin/orders', 'GET /admin/orders/:orderId'],
  'orders.cancel': ['POST /admin/orders/:orderId/cancel'],
  'policies.read': lines(`
    GET /admin/policies
    GET /admin/policies/subjects/:scope
    GET /admin/policies/:key/scopes/:scope
    GET /admin/policies/:key/scopes/:scope/history
    PUT /admin/policies/:key/scopes/:scope
    POST /admin/policies/:key/scopes/:scope/scheduled/:revision/cancel
    GET /admin/courier-addition-rules
    GET /admin/courier-payout-rules
    GET /admin/courier-payout-rules/scopes
    GET /admin/maps/providers
  `),
  'policies.finance.manage': lines(`
    POST /admin/courier-addition-rules
    POST /admin/courier-addition-rules/:ruleId/retire
    POST /admin/courier-payout-rules
    POST /admin/courier-payout-rules/:ruleId/retire
  `),
  'pricing.manage': lines(`
    GET /admin/pricing/scopes
    GET /admin/pricing/commission-effective
    GET /admin/pricing/rules
    POST /admin/pricing/delivery-fee-rules
    POST /admin/pricing/commission-rules
    POST /admin/pricing/delivery-fee-rules/:ruleId/retire
    POST /admin/pricing/commission-rules/:ruleId/retire
  `),
  'retention.read': lines(`
    GET /admin/retention
    POST /admin/retention/dry-runs
    GET /admin/retention/runs
    GET /admin/retention/holds
  `),
  'retention.manage': lines(`
    POST /admin/retention/holds
    POST /admin/retention/holds/:holdId/release
  `),
  'roles.platform.manage': ['POST /admin/staff'],
  'orders.read+users.read': ['GET /admin/directory/customers/:customerId'],
  'users.read': lines(`
    GET /admin/users/:userId
    GET /admin/customers/:customerId/cash-block
    GET /admin/directory/customers
    GET /admin/directory/customers/options
  `),
  'users.suspend': ['POST /admin/users/:userId/suspend', 'POST /admin/users/:userId/activate'],
};

/**
 * Every `@Public()` route, written out by hand: a new public route must be added here on purpose.
 * The payment webhook is public but gated by the provider signature over the raw body
 * (T-PAYMENT-003; its own refusals are asserted in payment-webhooks.int-spec.ts).
 */
export const PUBLIC_ROUTES: string[] = [
  'GET /address-rules/:country',
  'GET /branding',
  'GET /categories',
  'GET /coverage',
  'GET /health/live',
  'GET /health/ready',
  'GET /maps/tiles',
  'GET /phone-countries',
  'GET /products/:productId',
  'GET /stores',
  'GET /stores/:storeId',
  'GET /stores/:storeId/products',
  'GET /stores/:storeId/reviews',
  'POST /auth/login',
  'POST /auth/password-reset/confirm',
  'POST /auth/password-reset/request',
  'POST /auth/refresh',
  'POST /auth/register',
  'POST /merchant-invitations/accept',
  'POST /merchant-invitations/existing-account/accept',
  'POST /merchant-invitations/existing-account/code',
  'POST /payments/webhooks/:providerKey/:configId',
  'POST /settlements/payout-webhooks/:providerKey',
];
