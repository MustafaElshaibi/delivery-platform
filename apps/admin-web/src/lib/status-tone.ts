/** What a status asks of staff: nothing, a look, an action, or that something went wrong. */
export type StatusTone = 'good' | 'warn' | 'bad' | 'info' | 'plain';

const STATUSES: Record<Exclude<StatusTone, 'plain'>, string[]> = {
  good: [
    'ACCEPTED',
    'ACTIVE',
    'APPROVED',
    'CAPTURED',
    'COLLECTED',
    'COMPLETED',
    'CONFIRMED',
    'CURRENT',
    'DELIVERED',
    'ON_TIME',
    'PAID',
    'RESOLVED',
    'SUCCEEDED',
    'VERIFIED',
  ],
  // Someone has to decide or do something.
  warn: [
    'APPLIED',
    'ESCALATED',
    'NOT_COLLECTED',
    'OPEN',
    'PARTIALLY_PAID',
    'PAYOUT_PROCESSING',
    'PAUSED',
    'PENDING',
    'PENDING_APPROVAL',
    'PENDING_REVIEW',
    'PENDING_VERIFICATION',
    'PLACED',
    'PREPARED',
    'PROCESSING',
    'PROPOSED',
    'RECORDED',
    'REQUIRES_ACTION',
    'RETURN_REPORTED',
    'REVERIFICATION_REQUIRED',
    'SEARCHING',
    'SUBMITTED',
    'TEMPORARILY_CLOSED',
  ],
  bad: [
    'CANCELLED',
    'EXPIRED',
    'FAILED',
    'FULFILLMENT_FAILED',
    'LOCKED',
    'OVERDUE',
    'PAYOUT_FAILED',
    'PAYOUT_UNKNOWN',
    'REJECTED',
    'RETURNED',
    'SUSPENDED',
    'UNKNOWN',
  ],
  // Going on by itself.
  info: [
    'ASSIGNED',
    'AT_STORE',
    'AUTHORIZED',
    'AWAITING_PAYMENT',
    'EN_ROUTE',
    'IN_PROGRESS',
    'PICKED_UP',
    'PREPARING',
    'READY',
    'SCHEDULED',
  ],
};

const TONE_OF = new Map(
  Object.entries(STATUSES).flatMap(([tone, statuses]) =>
    statuses.map((status) => [status, tone as StatusTone] as const),
  ),
);

/** Drafts, ended and unknown statuses stay plain. */
export const toneOf = (status: string): StatusTone => TONE_OF.get(status) ?? 'plain';
