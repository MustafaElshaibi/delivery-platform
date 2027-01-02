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
  'accounting.read+users.read': ['FINANCE', 'SUPER_ADMIN'],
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
  'office_cash.record': ['FINANCE', 'SUPER_ADMIN'],
  'office_cash.approve': ['FINANCE', 'SUPER_ADMIN'],
  'payments.providers.manage': ['FINANCE', 'SUPER_ADMIN'],
  'payments.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'payments.outgoing.hold': ['FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'payments.outgoing.release': ['FINANCE', 'SUPER_ADMIN'],
  'refunds.propose': ['SUPPORT', 'FINANCE', 'SUPER_ADMIN'],
  'refunds.approve': ['FINANCE', 'SUPER_ADMIN'],
  'refunds.disburse': ['FINANCE', 'SUPER_ADMIN'],
  'payments.reconcile': ['FINANCE', 'SUPER_ADMIN'],
  'compensation.manage': ['FINANCE', 'SUPER_ADMIN'],
  'compensation.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier.pay.manage': ['FINANCE', 'SUPER_ADMIN'],
  'courier.pay.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier_cash.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'couriers.manage+deliveries.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'courier_cash.read+deliveries.manage': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'courier_cash.record': ['FINANCE', 'SUPER_ADMIN'],
  'couriers.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'customers.cash_block.lift': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'deliveries.manage': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'geo.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'merchants.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'store_types.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'banners.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'insights.read': ['FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'orders.cancel': ['SUPPORT', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'orders.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'orders.read+users.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'policies.finance.manage': ['FINANCE', 'SUPER_ADMIN'],
  'policies.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'branding.manage': ['SUPER_ADMIN'],
  'pricing.manage': ['FINANCE', 'SUPER_ADMIN'],
  'promotions.read': ['FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'promotions.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'promotions.approve': ['FINANCE', 'SUPER_ADMIN'],
  'retention.manage': ['SUPER_ADMIN'],
  'retention.read': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'operations.failed_jobs': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'notifications.templates.read': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'notifications.templates.manage': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'notifications.templates.publish': ['SUPER_ADMIN'],
  'roles.platform.manage': ['SUPER_ADMIN'],
  'users.read': ['SUPPORT', 'FINANCE', 'OPS_ADMIN', 'SUPER_ADMIN'],
  'users.suspend': ['OPS_ADMIN', 'SUPER_ADMIN'],
  'users.mfa_reset': ['SUPER_ADMIN'],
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
    GET /admin/failed-jobs/event-types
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
    GET /maps/search
    GET /maps/reverse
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
    POST /me/mfa/recovery-codes
    DELETE /me/mfa/totp
    GET /me/courier-application
    GET /me/courier-application/cities
    POST /me/courier-application
    GET /courier/nominations
    POST /courier/nominations/:nominationId/accept
    POST /courier/nominations/:nominationId/decline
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
    GET /me/merchant-application
    GET /me/merchant-application/options
    POST /me/merchant-application
    GET /me/favourite-stores
    GET /me/favourite-stores/ids
    PUT /me/favourite-stores/:storeId
    DELETE /me/favourite-stores/:storeId
    GET /cart
    DELETE /cart
    POST /cart/items
    PATCH /cart/items/:itemId
    DELETE /cart/items/:itemId
    POST /checkout/quote
    GET /checkout/quotes/:quoteId
    GET /checkout/windows
    GET /orders
    POST /orders
    GET /orders/:orderId
    GET /orders/:orderId/status-history
    GET /orders/:orderId/timeline
    GET /orders/:orderId/receipt
    GET /orders/:orderId/receipt/file
    GET /orders/:orderId/tracking
    GET /orders/:orderId/courier
    GET /orders/:orderId/messages
    POST /orders/:orderId/messages
    POST /orders/:orderId/messages/seen
    GET /orders/:orderId/review
    PUT /orders/:orderId/review
    POST /orders/:orderId/cancel
    POST /orders/:orderId/reorder
    POST /orders/:orderId/amendment/approve
    POST /orders/:orderId/amendment/decline
    POST /orders/:orderId/payment/checkout-session
    GET /orders/:orderId/payment
    GET /orders/:orderId/delivery-pin
    POST /orders/:orderId/delivery-pin
    POST /orders/:orderId/cash-answer
    GET /orders/:orderId/claims
    POST /orders/:orderId/claims
    POST /orders/:orderId/claims/:claimId/replacement-response
    POST /orders/:orderId/claims/:claimId/replacement-received
  `),
  'merchant.portal': lines(`
    GET /merchant/applications
    GET /merchant/memberships
    GET /merchant/stores/:storeId
    PATCH /merchant/stores/:storeId
    GET /merchant/stores/:storeId/coverage
    GET /merchant/stores/:storeId/coverage-map
    POST /merchant/stores/:storeId/status
    PUT /merchant/stores/:storeId/hours
    POST /merchant/stores/:storeId/closures
    DELETE /merchant/stores/:storeId/closures/:closureId
    PUT /merchant/stores/:storeId/busy
    GET /merchant/stores/:storeId/catalog
    POST /merchant/stores/:storeId/categories
    GET /merchant/stores/:storeId/catalog/import/file
    POST /merchant/stores/:storeId/catalog/import/preview
    POST /merchant/stores/:storeId/catalog/import
    PATCH /merchant/stores/:storeId/categories/:categoryId
    POST /merchant/stores/:storeId/products
    PATCH /merchant/stores/:storeId/products/:productId
    DELETE /merchant/stores/:storeId/products/:productId
    PUT /merchant/stores/:storeId/products/:productId/availability
    GET /merchant/stores/:storeId/inventory
    POST /merchant/stores/:storeId/inventory/:itemId/adjust
    GET /merchant/stores/:storeId/reviews
    GET /merchant/stores/:storeId/sales
    GET /merchant/stores/:storeId/offers
    GET /merchant/stores/:storeId/offers/:offerId
    POST /merchant/stores/:storeId/offers
    POST /merchant/stores/:storeId/offers/:offerId/activate
    POST /merchant/stores/:storeId/offers/:offerId/pause
    POST /merchant/stores/:storeId/offers/:offerId/resume
    POST /merchant/stores/:storeId/offers/:offerId/end
    POST /merchant/stores/:storeId/offers/:offerId/budget
    GET /merchant/merchants/:merchantId/settlements
    GET /merchant/merchants/:merchantId/settlements/:statementId
    GET /merchant/merchants/:merchantId/account
    GET /merchant/merchants/:merchantId/members
    POST /merchant/merchants/:merchantId/invitations
    DELETE /merchant/merchants/:merchantId/members/:memberId
    GET /merchant/merchants/:merchantId/documents
    POST /merchant/merchants/:merchantId/documents
    GET /merchant/merchants/:merchantId/documents/:documentId/download
    GET /merchant/merchants/:merchantId/couriers
    GET /merchant/merchants/:merchantId/couriers/nominations
    POST /merchant/merchants/:merchantId/couriers/nominations
    POST /merchant/merchants/:merchantId/couriers/nominations/:nominationId/revoke
    POST /merchant/merchants/:merchantId/couriers/:courierId/end
    GET /merchant/orders
    GET /merchant/orders/waiting
    GET /merchant/orders/to-start
    GET /merchant/orders/cancelled-alerts
    GET /merchant/orders/upcoming
    GET /merchant/orders/affected
    GET /merchant/stores/:storeId/later-orders
    PUT /merchant/stores/:storeId/later-orders
    GET /merchant/orders/:orderId
    GET /merchant/orders/:orderId/receipt
    GET /merchant/orders/:orderId/receipt/file
    POST /merchant/orders/:orderId/accept
    POST /merchant/orders/:orderId/unavailable-items
    POST /merchant/orders/:orderId/reject
    POST /merchant/orders/:orderId/start-preparing
    POST /merchant/orders/:orderId/ready
    POST /merchant/orders/:orderId/confirm-return
    GET /merchant/stores/:storeId/claims
    GET /merchant/stores/:storeId/claims/:claimId/photo
    POST /merchant/stores/:storeId/claims/:claimId/answer
    POST /merchant/stores/:storeId/claims/:claimId/replacement
    POST /merchant/stores/:storeId/claims/:claimId/replacement/withdraw
  `),
  'courier.work': lines(`
    GET /courier/me
    PUT /courier/me/availability
    POST /courier/me/location
    GET /courier/cash
    GET /courier/cash/hand-ins
    POST /courier/cash/hand-ins/:id/answer
    GET /courier/me/own-change
    POST /courier/me/own-change
    GET /courier/earnings
    GET /courier/earnings/statements
    GET /courier/earnings/statements/:statementId
    GET /courier/offers/current
    POST /courier/offers/:offerId/accept
    POST /courier/offers/:offerId/decline
    GET /courier/deliveries/current
    POST /courier/deliveries/:deliveryId/route
    GET /courier/deliveries/:deliveryId/messages
    POST /courier/deliveries/:deliveryId/messages
    POST /courier/deliveries/:deliveryId/messages/seen
    POST /courier/deliveries/:deliveryId/arrived
    POST /courier/deliveries/:deliveryId/picked-up
    POST /courier/deliveries/:deliveryId/departed
    POST /courier/deliveries/:deliveryId/delivered
    POST /courier/deliveries/:deliveryId/failed
    POST /courier/deliveries/:deliveryId/release
    GET /courier/deliveries/:deliveryId/incident-evidence
    POST /courier/deliveries/:deliveryId/incident-evidence
    POST /courier/deliveries/:deliveryId/incident-evidence/:evidenceId/supersede
    GET /courier/claims
    POST /courier/claims/:claimId/answer
  `),
  'audit.read': [
    'GET /admin/system/storage',
    'GET /admin/audit-logs',
    'GET /admin/audit-logs/terms',
  ],
  'accounting.read+users.read': ['GET /admin/choices/ledger-parties'],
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
    GET /admin/settlements/payout-providers
  `),
  'settlements.read': lines(`
    GET /admin/settlements/statements/:statementId/document
    GET /admin/settlements/statements/:statementId/document/file
    GET /admin/settlements/reports/payouts/document
    GET /admin/settlements/reports/payouts/document/file
    GET /admin/settlements/reports/in-flight/document
    GET /admin/settlements/reports/in-flight/document/file
    GET /admin/settlements/reports/payouts
    GET /admin/settlements/reports/payouts.csv
    GET /admin/settlements/reports/in-flight
    GET /admin/store-debts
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
  'office_cash.record': lines(`
    POST /admin/office-cash/records
  `),
  'office_cash.approve': lines(`
    POST /admin/office-cash/records/:recordId/confirm
    POST /admin/office-cash/records/:recordId/reject
  `),
  'accounting.read': lines(`
    GET /admin/office-cash/overview
    GET /admin/office-cash/records
    GET /admin/office-cash/records/:recordId
    GET /admin/office-cash/records/:recordId/evidence
    GET /admin/accounting/report-documents/:report
    GET /admin/accounting/report-documents/:report/file
    GET /admin/choices/ledger-accounts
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
    PUT /admin/settlements/payout-providers/:providerKey/webhook-secret
    DELETE /admin/settlements/payout-providers/:providerKey/previous-webhook-secret
  `),
  'payments.read': lines(`
    GET /admin/cash-refunds
    GET /admin/refund-requests
    GET /admin/orders/:orderId/refunds
    GET /admin/payment-cases
    GET /admin/payment-cases/:id
    GET /admin/claims
    GET /admin/claims/:claimId
    GET /admin/claims/:claimId/photo
  `),
  'payments.reconcile': lines(`
    POST /admin/payment-cases/:id/recheck
    POST /admin/payment-cases/:id/propose-resolution
    POST /admin/payment-cases/:id/approve-resolution
    POST /admin/payment-cases/:id/reject-resolution
  `),
  'payments.outgoing.hold': lines(`
    GET /admin/outgoing-money
    POST /admin/outgoing-money/holds
  `),
  'payments.outgoing.release': lines(`
    POST /admin/outgoing-money/release-proposals
    POST /admin/outgoing-money/release-proposals/approve
    POST /admin/outgoing-money/release-proposals/reject
  `),
  'refunds.propose': lines(`
    POST /admin/orders/:orderId/cash-refund-requests
    POST /admin/orders/:orderId/refund-requests
    POST /admin/refund-requests/:id/cancel
    POST /admin/claims/:claimId/proposals
    POST /admin/claim-proposals/:proposalId/withdraw
    POST /admin/claims/:claimId/replacement-outcome
  `),
  'refunds.approve': lines(`
    POST /admin/refund-requests/:id/approve
    POST /admin/refund-requests/:id/reject
    POST /admin/claim-proposals/:proposalId/approve
    POST /admin/claim-proposals/:proposalId/reject
  `),
  'refunds.disburse': lines(`
    GET /admin/refund-disbursements/:id/evidence
    POST /admin/refunds/:refundId/disbursement
    POST /admin/refund-disbursements/:id/confirm
    POST /admin/refund-disbursements/:id/reject
  `),
  'compensation.read': lines(`
    GET /admin/compensation-candidates
    GET /admin/delivery-incidents/:incidentId/evidence
    GET /admin/delivery-incidents/:incidentId/evidence/:evidenceId/url
    GET /admin/compensation-proposals
  `),
  'compensation.manage': lines(`
    POST /admin/delivery-incidents/:incidentId/compensation-proposals
    POST /admin/compensation-proposals/:id/approve
    POST /admin/compensation-proposals/:id/reject
  `),
  'courier.pay.read': ['GET /admin/courier-pay-additions', 'GET /admin/choices/deliveries'],
  'courier.pay.manage': lines(`
    POST /admin/deliveries/:deliveryId/courier-pay-additions
    POST /admin/courier-pay-additions/:id/approve
    POST /admin/courier-pay-additions/:id/reject
    POST /admin/courier-pay-additions/:id/reversals
    POST /admin/courier-pay-addition-reversals/:id/approve
    POST /admin/courier-pay-addition-reversals/:id/reject
  `),
  'courier_cash.read': lines(`
    GET /admin/cash-reconciliation/document
    GET /admin/cash-reconciliation/document/file
    GET /admin/choices/couriers
    GET /admin/couriers/:courierId/cash
    GET /admin/couriers/:courierId/cash/handovers/:handoverId
    GET /admin/cash-hand-ins/attention
    GET /admin/cash-discrepancies
    GET /admin/cash-answers
    GET /admin/couriers/:courierId/own-change
    GET /admin/cash-reconciliation
    GET /admin/cash-reconciliation/days
  `),
  'couriers.manage+deliveries.manage': lines(`
    GET /admin/dispatch-map
    GET /admin/dispatch-map/places
    GET /admin/dispatch-map/deliveries/:deliveryId
  `),
  'courier_cash.read+deliveries.manage': lines(`
    GET /admin/directory/couriers
    GET /admin/directory/couriers/options
    GET /admin/directory/couriers/:courierId
  `),
  'courier_cash.record': lines(`
    POST /admin/couriers/:courierId/cash/handovers
    POST /admin/couriers/:courierId/cash/close
    POST /admin/cash-hand-ins/:id/review
    POST /admin/cash-discrepancies/:id/propose
    POST /admin/cash-discrepancies/:id/approve
    POST /admin/cash-discrepancies/:id/reject
    POST /admin/cash-answers/:id/review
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
    POST /admin/deliveries/:deliveryId/platform-leg
    POST /admin/deliveries/:deliveryId/reassign
    GET /admin/deliveries/:deliveryId/custody-transfers
    GET /admin/deliveries/:deliveryId/messages
    GET /admin/delivery-incidents
    POST /admin/delivery-incidents/:incidentId/resolve
    POST /admin/delivery-incidents/:incidentId/evidence
    POST /admin/delivery-incidents/:incidentId/evidence/:evidenceId/supersede
    POST /admin/claims/:claimId/courier-reviews
    POST /admin/claim-courier-reviews/:reviewId/confirm
    POST /admin/claim-courier-reviews/:reviewId/reject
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
    GET /admin/geo/choices
    GET /admin/geo/cities
    POST /admin/geo/cities
    PATCH /admin/geo/cities/:cityId
    GET /admin/geo/cities/:cityId/service-areas
    POST /admin/geo/cities/:cityId/service-areas
    PATCH /admin/geo/service-areas/:areaId
  `),
  'merchants.manage': lines(`
    GET /admin/merchant-applications
    GET /admin/merchant-applications/:applicationId
    GET /admin/merchants
    POST /admin/merchants
    GET /admin/merchants/:merchantId
    GET /admin/merchants/:merchantId/account
    POST /admin/merchants/:merchantId/status
    POST /admin/merchants/:merchantId/stores
    PATCH /admin/stores/:storeId/admin-settings
    PATCH /admin/stores/:storeId/inventory-mode
    GET /admin/stores/:storeId/products
    POST /admin/stores/:storeId/products/:productId/prescription-mark
    POST /admin/stores/:storeId/products/:productId/prescription-clearance
    POST /admin/stores/:storeId/products/:productId/picture-removal
    GET /admin/stores/:storeId/coverage
    GET /admin/stores/:storeId/coverage-map
    PUT /admin/stores/:storeId/coverage
    GET /admin/stores/:storeId/later-orders
    POST /admin/stores/:storeId/suspension
    POST /admin/stores/:storeId/pictures/:slot/removal
    POST /admin/merchants/:merchantId/invitations
    DELETE /admin/merchants/:merchantId/members/:memberId
    GET /admin/merchants/:merchantId/documents
    POST /admin/merchants/:merchantId/documents
    GET /admin/merchants/:merchantId/documents/:documentId/download
    POST /admin/merchants/:merchantId/documents/:documentId/review
    POST /admin/merchants/:merchantId/documents/:documentId/withdrawal
  `),
  'banners.manage': lines(`
    GET /admin/markets/:marketId/banners
    GET /admin/markets/:marketId/banner-targets
    POST /admin/markets/:marketId/banners
    PATCH /admin/banners/:bannerId
    POST /admin/banners/:bannerId/removal
  `),
  'store_types.manage': lines(`
    GET /admin/store-types
    POST /admin/store-types
    PATCH /admin/store-types/:storeTypeId
    PUT /admin/store-types/:storeTypeId/markets/:marketId
    PUT /admin/store-types/:storeTypeId/markets/:marketId/later-orders
  `),
  'orders.read': [
    'GET /admin/overview',
    'GET /admin/orders',
    'GET /admin/orders/awaiting-answer',
    'GET /admin/orders/late',
    'GET /admin/orders/later-attention',
    'GET /admin/orders/:orderId',
  ],
  'insights.read': lines(`
    GET /admin/insights/sales
    GET /admin/insights/delivery
    GET /admin/insights/document
    GET /admin/insights/document/file
  `),
  'orders.cancel': ['POST /admin/orders/:orderId/cancel'],
  'branding.manage': lines(`
    GET /admin/report-design/reports
    POST /admin/report-design/sample
    POST /admin/report-design/sample/file
  `),
  'policies.read': lines(`
    GET /admin/choices/merchants
    GET /admin/choices/cities
    GET /admin/choices/stores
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
    POST /admin/courier-addition-rules/:ruleId/approve
    POST /admin/courier-addition-rules/:ruleId/reject
    POST /admin/courier-payout-rules
    POST /admin/courier-payout-rules/:ruleId/retire
  `),
  'promotions.read': lines(`
    GET /admin/store-offers
    GET /admin/promo-codes
    GET /admin/promo-codes/:codeId
  `),
  'promotions.manage': lines(`
    POST /admin/store-offers/:offerId/pause
    POST /admin/store-offers/:offerId/release
    POST /admin/store-offers/:offerId/end
    POST /admin/promo-codes
    POST /admin/promo-codes/:codeId/pause
    POST /admin/promo-codes/:codeId/end
  `),
  'promotions.approve': lines(`
    POST /admin/promo-codes/:codeId/activate
    POST /admin/promo-codes/:codeId/resume
    POST /admin/promo-codes/:codeId/budget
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
    GET /admin/choices/accounts
    GET /admin/users/:userId
    GET /admin/customers/:customerId/cash-block
    GET /admin/directory/customers
    GET /admin/directory/customers/options
  `),
  'users.suspend': [
    'POST /admin/users/:userId/suspend',
    'POST /admin/users/:userId/activate',
    'POST /admin/users/:userId/sessions/revoke',
  ],
  'users.mfa_reset': ['POST /admin/users/:userId/mfa/reset'],
};

/**
 * Every `@Public()` route, written out by hand: a new public route must be added here on purpose.
 * The payment webhook is public but gated by the provider signature over the raw body
 * (T-PAYMENT-003; its own refusals are asserted in payment-webhooks.int-spec.ts). The same holds
 * for delivery receipts (T-NOTIFY-007).
 */
export const PUBLIC_ROUTES: string[] = [
  'GET /address-rules/:country',
  'GET /banners',
  'GET /branding',
  'GET /categories',
  // Meta's check of the receipt URL; gated by the account's verify token.
  'GET /communications/receipts/:providerId',
  'GET /coverage',
  'GET /health/live',
  'GET /health/ready',
  'GET /maps/tiles',
  'GET /phone-countries',
  'GET /products/:productId',
  'GET /store-types',
  'GET /search',
  'GET /store-offers',
  'GET /stores',
  'GET /stores/:storeId',
  'GET /stores/:storeId/offers',
  'GET /stores/:storeId/products',
  'GET /stores/:storeId/reviews',
  'POST /auth/login',
  'POST /auth/password-reset/confirm',
  'POST /auth/password-reset/request',
  'POST /auth/refresh',
  'POST /auth/register',
  // Delivery receipts: gated by the provider's signature (delivery-receipts.int-spec.ts).
  'POST /communications/receipts/:providerId',
  'POST /merchant-invitations/accept',
  'POST /merchant-invitations/existing-account/accept',
  'POST /merchant-invitations/existing-account/code',
  // The fixed page a customer sees after the provider's page; it reads nothing (T-PAYMENT-010).
  'GET /payments/return/orders/:orderId/payment',
  'POST /payments/webhooks/:providerKey/:configId',
  'POST /settlements/payout-webhooks/:providerKey',
];

/**
 * Step-up (T-AUTH-018, ADR-0027, D-002c): whether a route needs a recent proof of identity.
 * Written out by hand like the rest of this file. EVERY authenticated route that is not a GET
 * needs a line here, and so does a GET that requires step-up. A `no` says why; `Open:` marks a
 * decision D-002c does not clearly cover (docs/authorization.md).
 * `byPolicy`: the service decides from the policy being changed (POLICY_STEP_UP).
 */
export type StepUp = { stepUp: true } | { stepUp: false; why: string } | { stepUp: 'by-policy' };

const yes: StepUp = { stepUp: true };
const byPolicy: StepUp = { stepUp: 'by-policy' };
const no = (why: string): StepUp => ({ stepUp: false, why });

const OWN = 'own account data';
const OWN_CREDENTIAL = 'own credential; the current password is asked for in the body';
const SIGN_IN = 'part of signing in or out; step-up itself must work when stale';
const OWN_ORDER = "the customer's own cart or order";
const COURIER = "the courier's own work; no role, payout or configuration change";
const BRANCH = 'branch operation of a member; no membership or payout change';
const REVIEW = 'hides or shows a review; no money or access change';
const TICKET = 'support ticket: text and references, no money or access change';
const GEOGRAPHY = 'Open: geography and market configuration, commercial activation included';

export const STEP_UP: Record<string, StepUp> = {
  // Own account, own session, files.
  'PATCH /me': no(OWN),
  'DELETE /me/sessions/:sessionId': yes,
  'POST /me/password': no(OWN_CREDENTIAL),
  'POST /me/phone/change': yes,
  'POST /me/email/change': yes,
  'POST /me/phone/verification': no('sends a code to the own phone'),
  'POST /me/email/verification': no('sends a code to the own email'),
  'POST /me/verifications/:challengeId/confirm': no('proved by the code itself'),
  'POST /me/mfa/totp/enroll': yes,
  'POST /me/mfa/totp/activate': yes,
  'POST /me/mfa/recovery-codes': yes,
  'DELETE /me/mfa/totp': yes,
  'POST /me/courier-application': no('own application; approval is a staff action'),
  'POST /me/merchant-application': no('own application; approval is a staff action'),
  'POST /me/notifications/read-all': no(OWN),
  'POST /me/notifications/:notificationId/read': no(OWN),
  'POST /me/device-tokens': no(OWN),
  'PUT /me/device-tokens/:deviceTokenId': no(OWN),
  'DELETE /me/device-tokens/:deviceTokenId': no(OWN),
  'POST /me/merchant-invitations/accept': no('proved by the one-time invitation code'),
  'POST /auth/logout': no(SIGN_IN),
  'POST /auth/mfa/verify': no(SIGN_IN),
  'POST /auth/step-up': no(SIGN_IN),
  'POST /realtime/tickets': no('a single-use ticket for the same session'),
  'POST /files/uploads': no('a private upload; using the file is checked where it is attached'),
  'POST /files/:fileId/complete': no('own upload'),
  'DELETE /files/:fileId': no('own upload or picture; documents and evidence cannot be removed'),
  'POST /me/addresses': no(OWN),
  'PATCH /me/addresses/:addressId': no(OWN),
  'DELETE /me/addresses/:addressId': no(OWN),
  'POST /me/addresses/:addressId/default': no(OWN),

  // Customer ordering.
  'PUT /me/favourite-stores/:storeId': no(OWN),
  'DELETE /me/favourite-stores/:storeId': no(OWN),
  'POST /orders/:orderId/reorder': no(OWN_ORDER),
  'DELETE /cart': no(OWN_ORDER),
  'POST /cart/items': no(OWN_ORDER),
  'PATCH /cart/items/:itemId': no(OWN_ORDER),
  'DELETE /cart/items/:itemId': no(OWN_ORDER),
  'POST /checkout/quote': no(OWN_ORDER),
  'POST /orders': no(OWN_ORDER),
  'POST /orders/:orderId/cancel': no(OWN_ORDER),
  'POST /orders/:orderId/amendment/approve': no(OWN_ORDER),
  'POST /orders/:orderId/amendment/decline': no(OWN_ORDER),
  'POST /orders/:orderId/payment/checkout-session': no('pays the own order at the provider'),
  'POST /orders/:orderId/delivery-pin': no(OWN_ORDER),
  'POST /orders/:orderId/cash-answer': no(OWN_ORDER),
  'PUT /orders/:orderId/review': no(OWN_ORDER),

  // Courier work.
  'POST /courier/deliveries/:deliveryId/route': no('reads a road route; stores nothing'),
  'PUT /courier/me/availability': no(COURIER),
  'POST /courier/me/location': no(COURIER),
  'POST /courier/me/own-change': no(COURIER),
  'POST /courier/offers/:offerId/accept': no(COURIER),
  'POST /courier/offers/:offerId/decline': no(COURIER),
  'POST /courier/cash/hand-ins/:id/answer': no(COURIER),
  'POST /courier/deliveries/:deliveryId/messages': no('a message to the customer of the delivery'),
  'POST /courier/deliveries/:deliveryId/messages/seen': no('marks messages as seen'),
  'POST /orders/:orderId/messages': no('a message to the courier of the own order'),
  'POST /orders/:orderId/messages/seen': no('marks messages as seen'),
  'POST /courier/deliveries/:deliveryId/arrived': no(COURIER),
  'POST /courier/deliveries/:deliveryId/picked-up': no(COURIER),
  'POST /courier/deliveries/:deliveryId/departed': no(COURIER),
  'POST /courier/deliveries/:deliveryId/delivered': no(COURIER),
  'POST /courier/deliveries/:deliveryId/failed': no(COURIER),
  'POST /courier/deliveries/:deliveryId/release': no(COURIER),
  'POST /courier/deliveries/:deliveryId/incident-evidence': no(COURIER),
  'POST /courier/deliveries/:deliveryId/incident-evidence/:evidenceId/supersede': no(COURIER),

  // Answering a merchant's nomination: Operations still approves before any work.
  'POST /courier/nominations/:nominationId/accept': no('own answer; Operations still approves'),
  'POST /courier/nominations/:nominationId/decline': no('own answer; gives no access'),

  // Merchant portal. Member actions of owners need step-up (D-002c).
  // Merchant couriers: who works for the merchant and handles its cash (ADR-0041).
  'POST /merchant/merchants/:merchantId/couriers/nominations': yes,
  'POST /merchant/merchants/:merchantId/couriers/:courierId/end': yes,
  'POST /merchant/merchants/:merchantId/couriers/nominations/:nominationId/revoke': no(
    'withdraws an unanswered nomination; only takes access away',
  ),
  'POST /merchant/merchants/:merchantId/invitations': yes,
  'DELETE /merchant/merchants/:merchantId/members/:memberId': yes,
  'POST /merchant/merchants/:merchantId/documents': no(
    'Open: verification document of the merchant, not a member or payout action',
  ),
  'PATCH /merchant/stores/:storeId': no(BRANCH),
  'POST /merchant/stores/:storeId/status': no(BRANCH),
  'PUT /merchant/stores/:storeId/hours': no(BRANCH),
  'PUT /merchant/stores/:storeId/busy': no(BRANCH),
  'POST /merchant/stores/:storeId/closures': no(BRANCH),
  'DELETE /merchant/stores/:storeId/closures/:closureId': no(BRANCH),
  'POST /merchant/stores/:storeId/categories': no(BRANCH),
  'POST /merchant/stores/:storeId/catalog/import/preview': no(BRANCH),
  'POST /merchant/stores/:storeId/catalog/import': no(BRANCH),
  'PATCH /merchant/stores/:storeId/categories/:categoryId': no(BRANCH),
  'POST /merchant/stores/:storeId/products': no(BRANCH),
  'PATCH /merchant/stores/:storeId/products/:productId': no(BRANCH),
  'DELETE /merchant/stores/:storeId/products/:productId': no(BRANCH),
  'PUT /merchant/stores/:storeId/products/:productId/availability': no(BRANCH),
  'POST /merchant/stores/:storeId/inventory/:itemId/adjust': no(BRANCH),
  // Offers and promo codes (ADR-0048). A store offer is paid by the store itself.
  'POST /merchant/stores/:storeId/offers': no(BRANCH),
  'POST /merchant/stores/:storeId/offers/:offerId/activate': no(BRANCH),
  'POST /merchant/stores/:storeId/offers/:offerId/pause': no(BRANCH),
  'POST /merchant/stores/:storeId/offers/:offerId/resume': no(BRANCH),
  'POST /merchant/stores/:storeId/offers/:offerId/end': no(BRANCH),
  'POST /merchant/stores/:storeId/offers/:offerId/budget': no(BRANCH),
  'POST /admin/store-offers/:offerId/pause': no('only stops the spending'),
  'POST /admin/store-offers/:offerId/end': no('only stops the spending'),
  'POST /admin/store-offers/:offerId/release': no('only lifts the pause; the store resumes'),
  'POST /admin/promo-codes': no('a draft spends nothing until it is approved'),
  'POST /admin/promo-codes/:codeId/pause': no('only stops the spending'),
  'POST /admin/promo-codes/:codeId/end': no('only stops the spending'),
  'POST /admin/promo-codes/:codeId/activate': yes,
  'POST /admin/promo-codes/:codeId/resume': yes,
  'POST /admin/promo-codes/:codeId/budget': yes,
  'POST /merchant/orders/:orderId/accept': no(BRANCH),
  'POST /merchant/orders/:orderId/unavailable-items': no(BRANCH),
  'POST /merchant/orders/:orderId/reject': no(BRANCH),
  'POST /merchant/orders/:orderId/start-preparing': no(BRANCH),
  'POST /merchant/orders/:orderId/ready': no(BRANCH),
  'POST /merchant/orders/:orderId/confirm-return': no(BRANCH),

  // Accounts, roles, permissions.
  'POST /admin/staff': yes,
  'POST /admin/users/:userId/roles': yes,
  'DELETE /admin/users/:userId/roles/:role': yes,
  'POST /admin/users/:userId/suspend': no(
    "Open: ends another account's sessions; not a role change",
  ),
  'POST /admin/users/:userId/activate': no('Open: restores access of another account'),
  'POST /admin/users/:userId/sessions/revoke': yes,
  'POST /admin/users/:userId/mfa/reset': yes,
  'POST /admin/customers/:customerId/cash-block/lift': no('Open: lifts a cash ordering block'),

  // Merchants: owner and member actions need step-up (D-002c).
  'POST /admin/merchants/:merchantId/invitations': yes,
  'DELETE /admin/merchants/:merchantId/members/:memberId': yes,
  'POST /admin/merchants': no('Open: creates an organisation without members'),
  'POST /admin/merchants/:merchantId/status': no('Open: approve, suspend or reject a merchant'),
  'POST /admin/merchants/:merchantId/stores': no('Open: merchant onboarding'),
  'PATCH /admin/stores/:storeId/admin-settings': no('Open: branch delivery mode'),
  'PATCH /admin/stores/:storeId/inventory-mode': no('Open: branch stock setting'),
  'POST /admin/stores/:storeId/products/:productId/prescription-mark': no(
    'Open: prescription mark; merchants.manage, a reason and an audit row',
  ),
  'POST /admin/stores/:storeId/products/:productId/prescription-clearance': no(
    'Open: prescription mark; merchants.manage, a reason and an audit row',
  ),
  'POST /admin/stores/:storeId/products/:productId/picture-removal': no(
    'Open: takes down a product picture that breaks the rules',
  ),
  'PUT /admin/stores/:storeId/coverage': no('Open: branch delivery coverage'),
  'POST /admin/stores/:storeId/suspension': no('Open: suspends or restores a branch'),
  'POST /admin/stores/:storeId/pictures/:slot/removal': no(
    'Open: takes down a branch picture that breaks the rules',
  ),
  'POST /admin/merchants/:merchantId/documents': no('Open: verification document'),
  'POST /admin/merchants/:merchantId/documents/:documentId/review': no(
    'Open: verification decision, not a member or payout action',
  ),
  'POST /admin/merchants/:merchantId/documents/:documentId/withdrawal': no(
    'Open: verification decision, not a member or payout action',
  ),

  // Home banners (T-CONTENT-001): content, no money or access; every change is audited.
  'POST /admin/markets/:marketId/banners': no('content only, audited'),
  'PATCH /admin/banners/:bannerId': no('content only, audited'),
  'POST /admin/banners/:bannerId/removal': no('content only, audited'),
  // Store types (D-068). The service asks for step-up where a change calls for it.
  'POST /admin/store-types': no('Open: a new type is offered nowhere until enabled'),
  'PATCH /admin/store-types/:storeTypeId': no(
    'loosening a regulated type, or showing hidden addresses of existing branches, needs step-up in the service (store-types.int-spec.ts)',
  ),
  'PUT /admin/store-types/:storeTypeId/markets/:marketId': no(
    'enabling a regulated type needs step-up in the service (store-types.int-spec.ts)',
  ),

  'PUT /admin/store-types/:storeTypeId/markets/:marketId/later-orders': no(
    'allowing it for a regulated type needs step-up in the service',
  ),
  'PUT /merchant/stores/:storeId/later-orders': no(
    'Open: whether a branch takes orders for later; owner or manager, audited',
  ),

  // Couriers, deliveries, orders.
  'POST /admin/couriers/:courierId/approve': no(
    'Open: onboarding decision; it grants the COURIER account role',
  ),
  'POST /admin/couriers/:courierId/reject': no('Open: onboarding decision'),
  'POST /admin/couriers/:courierId/suspend': no(
    "Open: removes the COURIER role and ends the courier's sessions",
  ),
  'POST /admin/couriers/:courierId/reinstate': no('Open: restores the COURIER role'),
  'POST /admin/deliveries/:deliveryId/platform-leg': no(
    'dispatch operation; the customer total never changes',
  ),
  'POST /admin/deliveries/:deliveryId/assign': no('dispatch operation, no money'),
  'POST /admin/deliveries/:deliveryId/reassign': no('dispatch operation, no money'),
  'POST /admin/deliveries/:deliveryId/handover-confirmation': no(
    'Open: records a custody handover',
  ),
  'POST /admin/delivery-incidents/:incidentId/resolve': no(
    'Open: decides a delivery outcome; money is decided on its own routes',
  ),
  'POST /admin/delivery-incidents/:incidentId/evidence': no(
    'adds a file to an incident; kept, audited, no money or access change',
  ),
  'POST /admin/delivery-incidents/:incidentId/evidence/:evidenceId/supersede': no(
    'marks a file as wrong (kept); no money or access change',
  ),
  'POST /admin/orders/:orderId/cancel': no(
    'Open: order lifecycle; may cause an automatic refund of a captured payment',
  ),

  // Money: refunds, compensation, cash, pay.
  'POST /admin/orders/:orderId/refund-requests': yes,
  'POST /admin/orders/:orderId/cash-refund-requests': yes,
  'POST /admin/refund-requests/:id/approve': yes,
  'POST /admin/refund-requests/:id/reject': yes,
  'POST /admin/refund-requests/:id/cancel': yes,
  'POST /admin/outgoing-money/holds': yes,
  'POST /admin/outgoing-money/release-proposals': yes,
  'POST /admin/outgoing-money/release-proposals/approve': yes,
  'POST /admin/outgoing-money/release-proposals/reject': yes,
  'POST /admin/refunds/:refundId/disbursement': yes,
  'POST /admin/refund-disbursements/:id/confirm': yes,
  'POST /admin/refund-disbursements/:id/reject': yes,
  'POST /admin/payment-cases/:id/recheck': yes,
  'POST /admin/payment-cases/:id/propose-resolution': yes,
  'POST /admin/payment-cases/:id/approve-resolution': yes,
  'POST /admin/payment-cases/:id/reject-resolution': yes,
  'POST /admin/delivery-incidents/:incidentId/compensation-proposals': yes,
  'POST /admin/compensation-proposals/:id/approve': yes,
  'POST /admin/compensation-proposals/:id/reject': yes,
  'POST /admin/deliveries/:deliveryId/courier-pay-additions': yes,
  'POST /admin/courier-pay-additions/:id/approve': yes,
  'POST /admin/courier-pay-additions/:id/reject': yes,
  'POST /admin/courier-pay-additions/:id/reversals': yes,
  'POST /admin/courier-pay-addition-reversals/:id/approve': yes,
  'POST /admin/courier-pay-addition-reversals/:id/reject': yes,
  'POST /admin/couriers/:courierId/cash/handovers': yes,
  'POST /admin/couriers/:courierId/cash/close': yes,
  'POST /admin/cash-hand-ins/:id/review': yes,
  'POST /admin/cash-discrepancies/:id/propose': yes,
  'POST /admin/cash-discrepancies/:id/approve': yes,
  'POST /admin/cash-discrepancies/:id/reject': yes,
  'POST /admin/cash-answers/:id/review': yes,
  'POST /orders/:orderId/claims': no(OWN_ORDER),
  'POST /orders/:orderId/claims/:claimId/replacement-response': no(OWN_ORDER),
  'POST /orders/:orderId/claims/:claimId/replacement-received': no(OWN_ORDER),
  'POST /merchant/stores/:storeId/claims/:claimId/answer': no(
    'the store says what happened; moves no money',
  ),
  'POST /merchant/stores/:storeId/claims/:claimId/replacement': no(
    'offers to send an item; moves no money',
  ),
  'POST /merchant/stores/:storeId/claims/:claimId/replacement/withdraw': no(
    'takes back an offer; moves no money',
  ),
  'POST /courier/claims/:claimId/answer': no(COURIER),
  'POST /admin/claims/:claimId/proposals': yes,
  'POST /admin/claim-proposals/:proposalId/withdraw': yes,
  'POST /admin/claim-proposals/:proposalId/approve': yes,
  'POST /admin/claim-proposals/:proposalId/reject': yes,
  'POST /admin/claims/:claimId/replacement-outcome': no(
    'records what happened; a decision still needs two people',
  ),
  'POST /admin/claims/:claimId/courier-reviews': no('a finding only; nothing is charged'),
  'POST /admin/claim-courier-reviews/:reviewId/confirm': no('a finding only; nothing is charged'),
  'POST /admin/claim-courier-reviews/:reviewId/reject': no('a finding only; nothing is charged'),

  // Settlement, payouts, destinations, collections, ledger corrections.
  'PUT /admin/settlements/payout-providers/:providerKey/webhook-secret': yes,
  'DELETE /admin/settlements/payout-providers/:providerKey/previous-webhook-secret': yes,
  'POST /admin/settlements/runs': yes,
  'POST /admin/settlements/statements/:statementId/submit': yes,
  'POST /admin/settlements/statements/:statementId/void': yes,
  'POST /admin/settlements/statements/:statementId/approve': yes,
  'POST /admin/settlements/statements/:statementId/return': yes,
  'POST /admin/settlements/payouts': yes,
  'POST /admin/settlements/payouts/:payoutId/cancel': yes,
  'POST /admin/settlements/payouts/:payoutId/approve': yes,
  'POST /admin/settlements/payouts/:payoutId/reject': yes,
  'POST /admin/settlements/payouts/:payoutId/cancel-unsent': yes,
  'POST /admin/settlements/payouts/:payoutId/mark-sent': yes,
  'POST /admin/settlements/payouts/:payoutId/confirm': yes,
  'POST /admin/settlements/payouts/:payoutId/report-failed': yes,
  'POST /admin/settlements/payouts/:payoutId/report-unknown': yes,
  'POST /admin/settlements/payouts/:payoutId/execute': yes,
  'POST /admin/settlements/payouts/:payoutId/fee': yes,
  'POST /admin/settlements/payouts/:payoutId/recheck': yes,
  'POST /admin/settlements/payouts/:payoutId/not-found/propose': yes,
  'POST /admin/settlements/payouts/:payoutId/not-found/approve': yes,
  'POST /admin/settlements/payouts/:payoutId/return/propose': yes,
  'POST /admin/settlements/payouts/:payoutId/return/approve': yes,
  'GET /admin/settlements/payouts/:payoutId/return-evidence': yes,
  'POST /admin/settlements/collections': yes,
  'POST /admin/settlements/collections/:collectionId/confirm': yes,
  'POST /admin/settlements/collections/:collectionId/reject': yes,
  'POST /admin/settlements/destinations': yes,
  'POST /admin/settlements/destinations/:destinationId/verify': yes,
  'POST /admin/settlements/destinations/:destinationId/reject': yes,
  'POST /admin/settlements/destinations/:destinationId/retire': yes,
  'POST /admin/ledger/adjustments': yes,
  'POST /admin/ledger/adjustments/:adjustmentId/approve': yes,
  'POST /admin/ledger/adjustments/:adjustmentId/reject': yes,
  'POST /admin/office-cash/records': yes,
  'POST /admin/office-cash/records/:recordId/confirm': yes,
  'POST /admin/office-cash/records/:recordId/reject': yes,

  // Configuration: policies, pricing, providers.
  'PUT /admin/policies/:key/scopes/:scope': byPolicy,
  'POST /admin/report-design/sample': no('shows made-up figures and saves nothing'),
  'POST /admin/report-design/sample/file': no('shows made-up figures and saves nothing'),
  'POST /admin/policies/:key/scopes/:scope/scheduled/:revision/cancel': byPolicy,
  'POST /admin/courier-addition-rules': yes,
  'POST /admin/courier-addition-rules/:ruleId/retire': yes,
  'POST /admin/courier-addition-rules/:ruleId/approve': yes,
  'POST /admin/courier-addition-rules/:ruleId/reject': yes,
  'POST /admin/courier-payout-rules': yes,
  'POST /admin/courier-payout-rules/:ruleId/retire': yes,
  'POST /admin/pricing/delivery-fee-rules': yes,
  'POST /admin/pricing/commission-rules': yes,
  'POST /admin/pricing/delivery-fee-rules/:ruleId/retire': yes,
  'POST /admin/pricing/commission-rules/:ruleId/retire': yes,
  'POST /admin/payment-providers': yes,
  'PATCH /admin/payment-providers/:id': yes,
  'PUT /admin/payment-providers/routes': yes,
  'POST /admin/payment-providers/:id/test-connection': yes,
  'POST /admin/communications/providers': yes,
  'PATCH /admin/communications/providers/:id': yes,
  'PUT /admin/communications/routes': yes,
  'POST /admin/communications/operators': yes,
  'DELETE /admin/communications/operators/:id': yes,
  'POST /admin/communications/test-send': yes,
  'POST /admin/notification-templates/preview': no('renders text; changes nothing'),
  'PUT /admin/notification-templates/draft': no('Open: a draft; publishing needs step-up'),
  'PUT /admin/notification-templates/:id/versions/:version/whatsapp-approval': no(
    'Open: approval record; publishing needs step-up',
  ),
  'POST /admin/notification-templates/:id/versions/:version/publish': yes,
  'POST /admin/notification-templates/:id/versions/:version/archive': yes,
  'POST /admin/notification-templates/:id/versions/:version/rollback': yes,
  'POST /admin/geo/countries': no(GEOGRAPHY),
  'PATCH /admin/geo/countries/:code': no(GEOGRAPHY),
  'POST /admin/geo/countries/:code/regions': no(GEOGRAPHY),
  'PATCH /admin/geo/regions/:regionId': no(GEOGRAPHY),
  'POST /admin/geo/markets': no(GEOGRAPHY),
  'PATCH /admin/geo/markets/:marketId': no(GEOGRAPHY),
  'POST /admin/geo/cities': no(GEOGRAPHY),
  'PATCH /admin/geo/cities/:cityId': no(GEOGRAPHY),
  'POST /admin/geo/cities/:cityId/service-areas': no(GEOGRAPHY),
  'PATCH /admin/geo/service-areas/:areaId': no(GEOGRAPHY),

  // Reviews: moderation only shows or hides text and a rating; audited with a reason.
  'POST /admin/reviews/:reviewId/hide': no(REVIEW),
  'POST /admin/reviews/:reviewId/restore': no(REVIEW),

  // Support tickets: text and references only; a ticket never moves money or changes access.
  'POST /support/tickets': no(TICKET),
  'POST /support/tickets/:ticketId/messages': no(TICKET),
  'POST /admin/support/tickets': no(TICKET),
  'POST /admin/support/tickets/:ticketId/messages': no(TICKET),
  'POST /admin/support/tickets/:ticketId/assign': no(TICKET),
  'POST /admin/support/tickets/:ticketId/priority': no(TICKET),
  'POST /admin/support/tickets/:ticketId/status': no(TICKET),

  // Operations.
  'POST /admin/failed-jobs/:jobId/retry': no('Open: re-runs a failed job; handlers are idempotent'),
  'POST /admin/retention/dry-runs': no('counts only; deletes nothing'),
  'POST /admin/retention/holds': no('Open: a hold only stops deletion; releasing it needs step-up'),
  'POST /admin/retention/holds/:holdId/release': yes,
};

/**
 * Step-up per business policy, for the two `by-policy` routes above: every policy of the registry
 * must be listed, so a new one is decided on purpose. `true`: finance, retention and payment
 * provider policies. `false` (operations, branding, map providers): Open where it matters.
 */
export const POLICY_STEP_UP: Record<string, boolean> = {
  'dispatch.radii': false,
  'dispatch.timing': false,
  'dispatch.escalation': false,
  'dispatch.store_leg': false,
  'order.acceptance': false,
  'order.arrival': false,
  'order.scheduled': false,
  'payment.methods': true,
  'payments.online_store_courier': true,
  'payments.online_collection': true,
  'order.minimum': true,
  'ordering.amendments': false,
  'checkout.quote': false,
  'customer.cash_orders': false,
  'customer.cash_value_limit': true,
  'customer.cash_frequency_limit': false,
  'customer.no_show_review': false,
  'delivery.unreachable': false,
  'delivery.pin': false,
  'delivery.pin_cash_threshold': false,
  'delivery.pin_risk': false,
  'delivery.tracking': false,
  'delivery.contact': false,
  'settlement.merchant_schedule': true,
  'settlement.courier_schedule': true,
  'settlement.payouts': true,
  'settlement.reconciliation': true,
  'settlement.destination_after_return': true,
  'ledger.adjustments': true,
  'accounting.office_cash': true,
  'settlement.courier_receivable_offset': true,
  'courier.cash_limit': true,
  'merchant.debt_limit': true,
  'promotions.limits': true,
  'courier.cash_remittance': true,
  'courier.own_change': true,
  'payments.cash_answer': true,
  'orders.item_claims': true,
  'payments.reconciliation': true,
  'payments.webhooks': true,
  'retention.payment_webhook_payloads': true,
  'retention.courier_location_pings': true,
  'retention.notification_payloads': true,
  'retention.message_addresses': true,
  'retention.delivery_messages': true,
  'retention.courier_latest_positions': true,
  'retention.audit_logs': true,
  'merchant.invitation': false,
  'merchant.courier_nomination': false,
  'support.tickets': false,
  'reviews.rules': false,
  'platform.branding': false,
  'platform.report_design': false,
  'maps.providers': false,
};
