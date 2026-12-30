/**
 * Which business events become in-app notifications, for whom (T-NOTIFY-001, ADR-0015).
 *
 * A reversible product choice, not an approved business rule: kept in this one pure function so
 * it can change cheaply. Notifications carry a type and minimal ids and statuses; clients render
 * the text in the user's language. Nothing here may contain an address, phone number or amount
 * (plan §17.3).
 */

/** The application a notification belongs to (the session's client type, DC-002). */
export type NotificationApp = 'CUSTOMER_APP' | 'COURIER_APP' | 'MERCHANT_WEB' | 'ADMIN_WEB';

export const NotificationType = {
  orderAccepted: 'ORDER_ACCEPTED',
  /** A later order was accepted: nothing is being prepared yet (T-ORDER-011). */
  scheduledOrderAccepted: 'ORDER_SCHEDULED_ACCEPTED',
  /** No courier has been found for a later order: it may be late (D-110). */
  orderMayBeLate: 'ORDER_MAY_BE_LATE',
  orderRejected: 'ORDER_REJECTED',
  orderExpired: 'ORDER_EXPIRED',
  orderCancelled: 'ORDER_CANCELLED',
  orderRevised: 'ORDER_REVISED',
  amendmentRequested: 'ORDER_AMENDMENT_REQUESTED',
  orderOnTheWay: 'ORDER_ON_THE_WAY',
  orderDelivered: 'ORDER_DELIVERED',
  orderNotDelivered: 'ORDER_NOT_DELIVERED',
  deliveryAssigned: 'DELIVERY_ASSIGNED',
  handoverConfirmed: 'DELIVERY_HANDOVER_CONFIRMED',
  /** To the customer: the courier wrote (T-DELIVERY-015). Never the text. */
  courierMessage: 'DELIVERY_COURIER_MESSAGE',
  /** To the courier: the customer wrote. */
  customerMessage: 'DELIVERY_CUSTOMER_MESSAGE',
  cashToConfirm: 'CASH_HAND_IN_TO_CONFIRM',
  /** To the branch's members: an order has not been answered (T-ORDER-016). */
  orderAwaitingAnswer: 'ORDER_AWAITING_ANSWER',
  /** To the branch's members: the customer cancelled an accepted later order (D-134). */
  orderCancelledByCustomer: 'ORDER_CANCELLED_BY_CUSTOMER',
  /** To the branch's members: staff cancelled a later order the store had accepted (D-140). */
  orderCancelledBySupport: 'ORDER_CANCELLED_BY_SUPPORT',
  deliveryCancelled: 'DELIVERY_CANCELLED',
  /** To the branch's members and the courier: an item was reported (T-PAYMENT-009). */
  claimToAnswer: 'ITEM_CLAIM_TO_ANSWER',
  /** To the customer: the store offers to send the item instead. */
  claimReplacementOffered: 'ITEM_CLAIM_REPLACEMENT_OFFERED',
  /** To the branch's members: the customer accepted a replacement, so send it. */
  claimReplacementAccepted: 'ITEM_CLAIM_REPLACEMENT_ACCEPTED',
  /** To the customer: the report was decided. Never the amount. */
  claimDecided: 'ITEM_CLAIM_DECIDED',
  supportReplied: 'SUPPORT_TICKET_REPLIED',
  supportResolved: 'SUPPORT_TICKET_RESOLVED',
  courierApplicationApproved: 'COURIER_APPLICATION_APPROVED',
  courierApplicationRejected: 'COURIER_APPLICATION_REJECTED',
  courierSuspended: 'COURIER_SUSPENDED',
  courierReinstated: 'COURIER_REINSTATED',
  merchantApplicationApproved: 'MERCHANT_APPLICATION_APPROVED',
  merchantApplicationRejected: 'MERCHANT_APPLICATION_REJECTED',
  accountContactChanged: 'ACCOUNT_CONTACT_CHANGED',
  accountMfaReset: 'ACCOUNT_MFA_RESET',
  accountMfaEnabled: 'ACCOUNT_MFA_ENABLED',
  accountMfaDisabled: 'ACCOUNT_MFA_DISABLED',
  accountRecoveryCodesReplaced: 'ACCOUNT_RECOVERY_CODES_REPLACED',
} as const;
export type NotificationTypeValue = (typeof NotificationType)[keyof typeof NotificationType];

/** Outbox events the policy reads (the worker registers one handler per type). */
export const NOTIFICATION_SOURCE_EVENTS = [
  'order.accepted',
  'order.rejected',
  'order.expired',
  'order.cancelled',
  'order.revised',
  'order.amendment_requested',
  'order.completed',
  'order.fulfillment_failed',
  'delivery.picked_up',
  'delivery.assigned',
  'delivery.custody_transferred',
  'delivery.handover_confirmed',
  'delivery.cancelled',
  'delivery.message_sent',
  // Finance recorded cash a courier handed in (T-SETTLEMENT-009).
  'payment.cash_handed_in',
  'support.ticket_replied',
  // Emitted for resolutions only (T-SUPPORT-001).
  'support.ticket_status_changed',
  // Operations decided a courier application or suspension (D-022).
  'courier.decided',
  // Staff approved or rejected a store application (T-MERCHANT-009).
  'merchant.application_decided',
  // How an account signs in was changed (D-061b, D-061c).
  'identity.account_security_changed',
  // A store has not answered an order by its reminder time (T-ORDER-016).
  'order.acceptance_reminder_due',
  // No courier takes a delivery; only a later order's customer is told (D-110).
  'delivery.escalated',
  // A wrong or missing item was reported, answered with a replacement, or decided.
  'claim.opened',
  'claim.replacement_offered',
  'claim.replacement_answered',
  'claim.decided',
] as const;

/** The outbox event as the policy sees it. */
export interface NotificationSource {
  eventType: string;
  payload: Record<string, unknown>;
}

/** The order's customer, when the event concerns an order (looked up by the caller). */
export interface NotificationParties {
  customerId: string;
  /** An order for a later time (T-ORDER-011). */
  later?: boolean;
}

/** The requester of a support ticket and the application it was opened from (DC-002). */
export interface NotificationTicketRequester {
  userId: string;
  app: NotificationApp;
}

export interface PlannedNotification {
  userId: string;
  app: NotificationApp;
  type: NotificationTypeValue;
  data: Record<string, string>;
}

const text = (payload: Record<string, unknown>, key: string): string | null => {
  const v = payload[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
};

/** Order statuses that notify the customer, and how. */
const ORDER_EVENTS: Record<string, NotificationTypeValue> = {
  'order.accepted': NotificationType.orderAccepted,
  'order.rejected': NotificationType.orderRejected,
  'order.expired': NotificationType.orderExpired,
  'order.cancelled': NotificationType.orderCancelled,
  'order.revised': NotificationType.orderRevised,
  'order.amendment_requested': NotificationType.amendmentRequested,
  'order.completed': NotificationType.orderDelivered,
  'order.fulfillment_failed': NotificationType.orderNotDelivered,
};

/** Support events that notify the ticket's requester. */
const TICKET_EVENTS: Record<string, NotificationTypeValue> = {
  'support.ticket_replied': NotificationType.supportReplied,
  'support.ticket_status_changed': NotificationType.supportResolved,
};

/**
 * Operations decisions told to the applicant, in the customer app (where the application lives;
 * a rejected or suspended courier holds no courier-app session). The staff's reason is internal
 * and is never in the event.
 */
const COURIER_DECISIONS: Record<string, NotificationTypeValue> = {
  approve: NotificationType.courierApplicationApproved,
  reject: NotificationType.courierApplicationRejected,
  suspend: NotificationType.courierSuspended,
  reinstate: NotificationType.courierReinstated,
};

/** Told to the applicant in the customer app; the reason stays out of the event. */
const APPLICATION_DECISIONS: Record<string, NotificationTypeValue> = {
  APPROVED: NotificationType.merchantApplicationApproved,
  REJECTED: NotificationType.merchantApplicationRejected,
};

const SECURITY_TYPES = [
  NotificationType.accountContactChanged,
  NotificationType.accountMfaReset,
  NotificationType.accountMfaEnabled,
  NotificationType.accountMfaDisabled,
  NotificationType.accountRecoveryCodesReplaced,
] as const;
const NOTIFICATION_APPS: readonly NotificationApp[] = [
  'CUSTOMER_APP',
  'COURIER_APP',
  'MERCHANT_WEB',
  'ADMIN_WEB',
];

/** Reasons that need no notification: the customer did it themself. */
const SELF_INFLICTED = new Set(['CUSTOMER_REQUEST']);

/** The states a store's work is in once it accepted; only the customer or staff cancel there. */
const ACCEPTED_STATES: readonly unknown[] = ['ACCEPTED', 'PREPARING', 'READY'];

/**
 * What the store is told when an order for a later time that it had accepted is cancelled: by the
 * customer (D-134) or by staff (D-140). Null for every other event.
 */
export function storeCancellationType(
  { eventType, payload }: NotificationSource,
  parties: NotificationParties | null,
): NotificationTypeValue | null {
  if (
    eventType !== 'order.cancelled' ||
    parties?.later !== true ||
    !ACCEPTED_STATES.includes(payload['from'])
  ) {
    return null;
  }
  return payload['reasonCode'] === 'CUSTOMER_REQUEST'
    ? NotificationType.orderCancelledByCustomer
    : NotificationType.orderCancelledBySupport;
}

export function plan(
  source: NotificationSource,
  parties: NotificationParties | null,
  requester: NotificationTicketRequester | null = null,
  /**
   * Who handles the branch's orders, for the events told to the store: the reminder (empty once
   * the order no longer waits) and the cancellation of an accepted later order.
   */
  storeHandlers: readonly string[] = [],
): PlannedNotification[] {
  const { eventType, payload } = source;
  const orderId = text(payload, 'orderId');

  const ticketType = TICKET_EVENTS[eventType];
  if (ticketType) {
    const ticketId = text(payload, 'ticketId');
    const ticketNumber = text(payload, 'ticketNumber');
    if (!requester || !ticketId || !ticketNumber) return [];
    return [
      {
        userId: requester.userId,
        app: requester.app,
        type: ticketType,
        data: { ticketId, ticketNumber },
      },
    ];
  }

  // Recorded in every application the account uses; the event carries no contact.
  if (eventType === 'identity.account_security_changed') {
    const userId = text(payload, 'userId');
    const type = SECURITY_TYPES.find((t) => t === text(payload, 'type'));
    const apps = Array.isArray(payload['apps']) ? payload['apps'] : [];
    if (!userId || !type) return [];
    return NOTIFICATION_APPS.filter((app) => apps.includes(app)).map((app) => ({
      userId,
      app,
      type,
      data: {},
    }));
  }

  if (eventType === 'courier.decided') {
    const courierId = text(payload, 'courierId');
    const type = COURIER_DECISIONS[text(payload, 'decision') ?? ''];
    if (!courierId || !type) return [];
    return [{ userId: courierId, app: 'CUSTOMER_APP', type, data: {} }];
  }

  if (eventType === 'merchant.application_decided') {
    const applicantId = text(payload, 'applicantId');
    const type = APPLICATION_DECISIONS[text(payload, 'decision') ?? ''];
    if (!applicantId || !type) return [];
    return [{ userId: applicantId, app: 'CUSTOMER_APP', type, data: {} }];
  }

  if (eventType === 'order.acceptance_reminder_due') {
    const storeId = text(payload, 'storeId');
    if (!orderId || !storeId) return [];
    return storeHandlers.map((userId) => ({
      userId,
      app: 'MERCHANT_WEB' as const,
      type: NotificationType.orderAwaitingAnswer,
      data: { orderId, storeId },
    }));
  }

  // D-134, D-140: the store accepted a later order and may already plan to cook it.
  const storeType = storeCancellationType(source, parties);
  const storeId = text(payload, 'storeId');
  const toStore: PlannedNotification[] =
    storeType && orderId && storeId
      ? storeHandlers.map((userId) => ({
          userId,
          app: 'MERCHANT_WEB',
          type: storeType,
          data: { orderId, storeId },
        }))
      : [];

  if (eventType.startsWith('claim.')) {
    const claimId = text(payload, 'claimId');
    const storeId = text(payload, 'storeId');
    if (!orderId || !claimId || !parties) return [];
    const toCustomer = (type: NotificationTypeValue): PlannedNotification[] => [
      { userId: parties.customerId, app: 'CUSTOMER_APP', type, data: { orderId, claimId } },
    ];
    const toMembers = (type: NotificationTypeValue): PlannedNotification[] =>
      storeId
        ? storeHandlers.map((userId) => ({
            userId,
            app: 'MERCHANT_WEB',
            type,
            data: { orderId, claimId, storeId },
          }))
        : [];
    if (eventType === 'claim.replacement_offered') {
      return toCustomer(NotificationType.claimReplacementOffered);
    }
    if (eventType === 'claim.decided') return toCustomer(NotificationType.claimDecided);
    if (eventType === 'claim.replacement_answered') {
      return payload['accept'] === true ? toMembers(NotificationType.claimReplacementAccepted) : [];
    }
    const courierId = text(payload, 'courierId');
    return [
      ...toMembers(NotificationType.claimToAnswer),
      ...(courierId
        ? [
            {
              userId: courierId,
              app: 'COURIER_APP' as const,
              type: NotificationType.claimToAnswer,
              data: { orderId, claimId },
            },
          ]
        : []),
    ];
  }

  const orderType = ORDER_EVENTS[eventType];
  if (orderType) {
    if (!orderId || !parties) return [];
    const reasonCode = text(payload, 'reasonCode');
    if (reasonCode && SELF_INFLICTED.has(reasonCode)) return toStore;
    return [
      ...toStore,
      {
        userId: parties.customerId,
        app: 'CUSTOMER_APP',
        type:
          parties.later && orderType === NotificationType.orderAccepted
            ? NotificationType.scheduledOrderAccepted
            : orderType,
        data: { orderId, ...(reasonCode ? { reasonCode } : {}) },
      },
    ];
  }

  // D-110: Operations is flagged as today; the customer of a later order is told too.
  if (eventType === 'delivery.escalated') {
    if (!orderId || !parties?.later) return [];
    return [
      {
        userId: parties.customerId,
        app: 'CUSTOMER_APP',
        type: NotificationType.orderMayBeLate,
        data: { orderId },
      },
    ];
  }

  if (eventType === 'delivery.picked_up') {
    if (!orderId || !parties) return [];
    return [
      {
        userId: parties.customerId,
        app: 'CUSTOMER_APP',
        type: NotificationType.orderOnTheWay,
        data: { orderId },
      },
    ];
  }

  // One notification until the other side has looked, however many messages follow.
  if (eventType === 'delivery.message_sent') {
    const courierId = text(payload, 'courierId');
    const deliveryId = text(payload, 'deliveryId');
    if (payload['firstUnread'] !== true || !orderId || !courierId || !deliveryId) return [];
    if (payload['author'] === 'CUSTOMER') {
      return [
        {
          userId: courierId,
          app: 'COURIER_APP',
          type: NotificationType.customerMessage,
          data: { deliveryId },
        },
      ];
    }
    return parties
      ? [
          {
            userId: parties.customerId,
            app: 'CUSTOMER_APP',
            type: NotificationType.courierMessage,
            data: { orderId },
          },
        ]
      : [];
  }

  // The courier confirms the amount in the app (T-SETTLEMENT-009). No amount: it is money.
  if (eventType === 'payment.cash_handed_in') {
    const courierId = text(payload, 'courierId');
    const handoverId = text(payload, 'handoverId');
    if (!courierId || !handoverId) return [];
    return [
      {
        userId: courierId,
        app: 'COURIER_APP',
        type: NotificationType.cashToConfirm,
        data: { handoverId },
      },
    ];
  }

  // A courier who accepted an offer knows already; one assigned by Operations does not.
  if (eventType === 'delivery.assigned' || eventType === 'delivery.custody_transferred') {
    const courierId = text(payload, 'courierId');
    const deliveryId = text(payload, 'deliveryId');
    if (payload['manual'] !== true || !courierId || !deliveryId) return [];
    return [
      {
        userId: courierId,
        app: 'COURIER_APP',
        type: NotificationType.deliveryAssigned,
        data: { deliveryId },
      },
    ];
  }

  // Staff cancelled the order before pickup (D-007): the courier holding it is released and
  // should not go to (or wait at) the store. The customer hears through order.cancelled.
  if (eventType === 'delivery.cancelled') {
    const courierId = text(payload, 'courierId');
    const deliveryId = text(payload, 'deliveryId');
    if (!courierId || !deliveryId) return [];
    return [
      {
        userId: courierId,
        app: 'COURIER_APP',
        type: NotificationType.deliveryCancelled,
        data: { deliveryId },
      },
    ];
  }

  // Support confirmed the handover (D-025 fallback): the courier can record the cash now.
  if (eventType === 'delivery.handover_confirmed') {
    const courierId = text(payload, 'courierId');
    const deliveryId = text(payload, 'deliveryId');
    if (!courierId || !deliveryId) return [];
    return [
      {
        userId: courierId,
        app: 'COURIER_APP',
        type: NotificationType.handoverConfirmed,
        data: { deliveryId },
      },
    ];
  }

  return [];
}
