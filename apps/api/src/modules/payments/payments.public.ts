/** Public contract of the payments module (AGENTS.md §2). */
import type { SealedColumn } from '../../platform/key-rotation/sealed-column.js';
export {
  CASH_HANDED_IN_EVENT,
  PaymentsService,
  type PaymentView,
} from './application/payments.service.js';
export {
  CashHandInService,
  type CoveredOrder,
  type HandInAnswerKind,
  type HandInRecord,
} from './application/cash-hand-in.service.js';
export type { OpenCashOrder } from './application/cash-coverage.js';
export { MAX_ORDERS_PER_HAND_IN, receiptNumberText } from './domain/cash-hand-in.js';
export { CashAnswerService, type CashCheckView } from './application/cash-answers.service.js';
export { CASH_ANSWERS, type CashAnswerKind } from './domain/cash-answer.js';
export { localDate } from './domain/cash-reconciliation.js';
export { CASH_KINDS, CashPostingsService } from './application/cash-postings.service.js';
export {
  CashReviewService,
  type CourierCashFigures,
  type DiscrepancyView,
  REVIEW_KINDS,
  type Resolution,
} from './application/cash-review.service.js';
export {
  OnlinePaymentsService,
  type ApplyResult,
  type CheckoutSession,
  type ClosingConsequence,
  type OnlinePaymentView,
  type ProviderObservation,
} from './application/online-payments.service.js';
export {
  CashRefundsService,
  type CashChain,
  type ClaimPaymentFacts,
  type ClaimRefundState,
} from './application/cash-refunds.service.js';
export type { ClaimSplit } from './application/refund-postings.service.js';
export { ITEM_CLAIM_REASON } from './domain/cash-refunds.js';
export { RefundsService } from './application/refunds.service.js';
export { RefundBackfillService } from './application/refund-backfill.service.js';
export { OnlinePostingsService } from './application/online-postings.service.js';
export {
  type LockedOrder,
  type OrderPaymentPort,
  type RefundLineSuggestion,
  OrderPaymentRegistry,
  type PaymentCancelReason,
} from './application/order-payment.port.js';
export { PaymentDeadlineService } from './application/payment-deadline.service.js';
export { PaymentRegistryService } from './application/payment-registry.service.js';
export { dayToClose, isOverdue } from './domain/cash-reconciliation.js';
export { WebhookVerifierRegistry } from './application/webhook-verifier.registry.js';
export type { MappedWebhook, WebhookEventAdapter } from './application/webhook-adapter.port.js';
export {
  projectAllowed,
  type ParsedWebhookEvent,
  type SignatureCheck,
  type WebhookProjection,
} from './domain/webhook-event.js';

/** Encrypted values this module owns (key rotation). */
export const PAYMENTS_SEALED_COLUMNS: readonly SealedColumn[] = [
  {
    table: 'payment_provider_configs',
    column: 'encrypted_credentials',
    purpose: 'communication-credentials',
  },
];
