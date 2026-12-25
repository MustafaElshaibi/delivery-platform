import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  constantTimeEqualHex,
  generateNumericCode,
  hmacCode,
} from '../../../common/security/codes.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  attemptsLeft,
  type ConfirmationStatus,
  type HandoverState,
  handoverState,
  CUSTOMER_CAUSED_FAILURES,
  issueRefusal,
  needsCustomerHistory,
  PIN_DIGITS,
  pinHashContext,
  pinRefusal,
  pinRequiredFor,
} from '../domain/delivery-pin.js';
import { ACTIVE_STATUSES, type DeliveryStatus } from '../domain/delivery-state.js';
import { FulfilmentRegistry } from './fulfilment-port.js';
import { OrderParties } from '../../ordering/ordering.public.js';

interface ConfirmationRow {
  id: string;
  deliveryId: string;
  assignmentId: string;
  customerId: string;
  status: ConfirmationStatus;
  pinHash: string | null;
  expiresAt: Date | null;
  attempts: number;
  maxAttempts: number;
  validityMinutes: number;
  issueCount: number;
  maxIssues: number;
}

/** What the courier app sees about the handover: never the code (D-025). */
export interface CourierHandoverView {
  state: HandoverState;
  attemptsLeft: number;
}

/** A delivery in progress whose handover still waits for the code (support's list). */
export interface PendingHandoverView {
  deliveryId: string;
  orderId: string;
  orderNumber: string;
  storeName: string;
  courierId: string | null;
  deliveryStatus: DeliveryStatus;
  state: HandoverState;
  attemptsLeft: number;
  /** Last change of the confirmation (issue, wrong code, lock). */
  updatedAt: Date;
}

/** What the customer app sees; `pin` only in the response that issued it. */
export interface CustomerPinView {
  /** False: this delivery needs no PIN (the courier confirms the handover alone). */
  pinRequired: boolean;
  /** Null until a courier is assigned, and after the delivery ended. */
  confirmationId: string | null;
  state: HandoverState | null;
  expiresAt: Date | null;
  attemptsLeft: number | null;
  /** New codes the customer may still ask for (D-025 re-issue limit). */
  issuesLeft: number | null;
  pin?: string;
}

const pinError = (code: string, message: string, left?: number) =>
  new DomainError(
    code === 'PIN_LOCKED' ||
      code === 'HANDOVER_ALREADY_CONFIRMED' ||
      code === 'PIN_NOT_AVAILABLE' ||
      code === 'PIN_ISSUE_LIMIT'
      ? 'CONFLICT'
      : 'RULE_VIOLATION',
    code,
    message,
    left === undefined ? [] : [{ field: 'attemptsLeft', issue: String(left) }],
  );

const MESSAGES: Record<string, string> = {
  PIN_REQUIRED: "Enter the customer's delivery code.",
  PIN_NOT_ISSUED: 'Ask the customer to open the order in the app to see the delivery code.',
  PIN_EXPIRED: 'The code has expired. Ask the customer to show a new one.',
  PIN_LOCKED: 'Too many wrong codes. Contact support to confirm the handover.',
  PIN_INCORRECT: 'The code is not correct.',
  HANDOVER_ALREADY_CONFIRMED: 'The handover is already confirmed.',
  PIN_NOT_AVAILABLE: 'There is no delivery code for this order now.',
  PIN_ISSUE_LIMIT:
    'You have asked for the most codes allowed. Contact support to confirm the handover.',
};
const refuse = (code: string, left?: number) => pinError(code, MESSAGES[code] ?? code, left);

/**
 * Delivery confirmation PIN (T-DELIVERY-009, D-025, ADR-0018). One confirmation per assignment of
 * a delivery that needs a PIN. The code is generated when the customer asks for it, returned once
 * in that response and stored only as HMAC(OTP key, `delivery-pin:<id>:<code>`); asking again
 * issues a new code and the old one stops working. Wrong codes are counted in their own committed
 * transaction (see {@link tryCourierPin}); the handover is marked CONFIRMED only in the delivered
 * transaction, together with the cash. Never returned to the courier; never logged, audited or
 * sent through the outbox or the idempotency store.
 *
 * Lock order (as everywhere in delivery): order → delivery → confirmation.
 */
@Injectable()
export class DeliveryPinService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly audit: AuditLogService,
    private readonly merchants: MerchantQueries,
    private readonly outbox: OutboxWriter,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * At delivery creation (DC-004), once: online orders always; cash orders when a risk rule of
   * the market applies (threshold, every cash order, new customer, prior customer-caused
   * failures). The customer's history is read only when a rule needs it.
   */
  async requiredFor(
    db: TransactionClient,
    input: {
      orderId: string;
      marketId: string;
      /** Delivery zone of the drop-off (policy scope). */
      serviceAreaId: string | null;
      paymentMethod: 'CASH' | 'ONLINE';
      cashToCollectMinor: bigint;
    },
  ): Promise<boolean> {
    if (input.paymentMethod === 'ONLINE') return true;
    const scope = { marketId: input.marketId, serviceAreaId: input.serviceAreaId };
    const [threshold, risk] = await Promise.all([
      this.policies.get('delivery.pin_cash_threshold', scope, db),
      this.policies.require('delivery.pin_risk', scope, db),
    ]);
    const rules = {
      allCashOrders: risk.allCashOrders,
      newCustomers: risk.newCustomers,
      failedDeliveriesAtLeast: risk.failedDeliveriesAtLeast,
    };
    const customer = needsCustomerHistory(rules)
      ? await this.fulfilment.get().customerRisk(db, input.orderId, {
          causes: CUSTOMER_CAUSED_FAILURES,
          lookbackDays: risk.failedDeliveriesLookbackDays,
        })
      : null;
    return pinRequiredFor({
      paymentMethod: input.paymentMethod,
      cashToCollectMinor: input.cashToCollectMinor,
      cashThresholdMinor: threshold ? BigInt(threshold.atOrAbove.amountMinor) : null,
      rules,
      customer,
    });
  }

  /**
   * In the assignment transaction: the new assignment gets its own confirmation; any earlier one
   * of the delivery stops working. No-op for deliveries without a PIN.
   */
  async openForAssignment(
    tx: TransactionClient,
    input: { deliveryId: string; assignmentId: string },
  ): Promise<void> {
    const d = await tx.delivery.findUniqueOrThrow({
      where: { id: input.deliveryId },
      select: { pinRequired: true, orderId: true, marketId: true },
    });
    if (!d.pinRequired) return;
    await this.supersedeLive(tx, input.deliveryId);
    const rule = await this.policies.require('delivery.pin', { marketId: d.marketId }, tx);
    await tx.deliveryConfirmation.create({
      data: {
        deliveryId: input.deliveryId,
        assignmentId: input.assignmentId,
        customerId: await this.fulfilment.get().customerOf(tx, d.orderId),
        maxAttempts: rule.maxAttempts,
        validityMinutes: rule.validityMinutes,
        maxIssues: rule.maxIssues,
      },
    });
  }

  /** The assignment ended without a handover (release, incident resolution): the code is void. */
  async supersedeLive(tx: TransactionClient, deliveryId: string): Promise<void> {
    await tx.deliveryConfirmation.updateMany({
      where: { deliveryId, status: { in: ['PENDING', 'ACTIVE', 'LOCKED'] } },
      data: { status: 'SUPERSEDED' },
    });
  }

  /** For the courier's current delivery view. */
  async courierView(deliveryId: string, assignmentId: string): Promise<CourierHandoverView | null> {
    const c = await this.prisma.deliveryConfirmation.findUnique({ where: { assignmentId } });
    if (!c || c.deliveryId !== deliveryId) return null;
    return { state: handoverState(c, new Date()), attemptsLeft: attemptsLeft(c) };
  }

  /**
   * The customer's view of the PIN for one of their orders. Ordering checks that the order is
   * theirs first; the confirmation's own customer binding is checked again here.
   */
  async customerView(orderId: string, customerId: string): Promise<CustomerPinView> {
    const d = await this.prisma.delivery.findFirst({
      where: { orderId },
      select: { id: true, pinRequired: true, status: true, assignmentId: true },
    });
    if (!d || !d.pinRequired) return none(d?.pinRequired ?? false);
    const c = await this.currentOf(this.prisma, d);
    if (!c || c.customerId !== customerId) return none(true);
    return {
      pinRequired: true,
      confirmationId: c.id,
      state: handoverState(c, new Date()),
      expiresAt: c.status === 'ACTIVE' ? c.expiresAt : null,
      attemptsLeft: attemptsLeft(c),
      issuesLeft: Math.max(0, c.maxIssues - c.issueCount),
    };
  }

  /**
   * Issues a new code for the customer and returns it, once. Earlier codes stop working; wrong
   * attempts so far still count. Deliberately not idempotent-replayed: the response holds the code.
   */
  async issueForCustomer(orderId: string, customerId: string): Promise<CustomerPinView> {
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.delivery.findFirst({
        where: { orderId },
        select: { id: true, pinRequired: true, status: true, assignmentId: true },
      });
      if (!d || !d.pinRequired) throw refuse('PIN_NOT_AVAILABLE');
      const c = await this.currentOf(tx, d, true);
      if (!c || c.customerId !== customerId) throw refuse('PIN_NOT_AVAILABLE');
      const refusal = issueRefusal(c);
      if (refusal) throw refuse(refusal);

      const pin = generateNumericCode(PIN_DIGITS);
      const rows = await tx.$queryRaw<{ expiresAt: Date; attempts: number; issueCount: number }[]>`
        UPDATE delivery_confirmations
           SET status = 'ACTIVE',
               pin_hash = ${hmacCode(this.env.OTP_HMAC_SECRET, pinHashContext(c.id), pin)},
               issued_at = now(),
               expires_at = now() + make_interval(mins => validity_minutes),
               issue_count = issue_count + 1,
               updated_at = now()
         WHERE id = ${c.id}::uuid AND status IN ('PENDING', 'ACTIVE')
           AND issue_count < max_issues
        RETURNING expires_at AS "expiresAt", attempts, issue_count AS "issueCount"`;
      const row = rows[0];
      if (!row) throw refuse('PIN_NOT_AVAILABLE');
      return {
        pinRequired: true,
        confirmationId: c.id,
        state: 'ACTIVE',
        expiresAt: row.expiresAt,
        attemptsLeft: Math.max(0, c.maxAttempts - row.attempts),
        issuesLeft: Math.max(0, c.maxIssues - row.issueCount),
        pin,
      };
    });
  }

  /**
   * Before the delivered transaction, in its OWN transaction, so a wrong code is counted even
   * though the delivered request then fails (that transaction rolls back). Counts only real
   * comparisons by the courier holding the current assignment, while the delivery can still be
   * delivered; anything else returns silently and the delivered action answers with its own error
   * (or replays its stored response). A correct code changes nothing here: the delivered
   * transaction confirms it together with the cash.
   */
  async tryCourierPin(courierId: string, deliveryId: string, pin: string | undefined) {
    if (pin === undefined) return;
    const wrong = await this.prisma.$transaction(async (tx) => {
      const ref = await tx.delivery.findUnique({
        where: { id: deliveryId },
        select: { orderId: true, pinRequired: true },
      });
      if (!ref?.pinRequired) return null;
      await this.fulfilment.get().lockOrder(tx, ref.orderId);
      const rows = await tx.$queryRaw<
        { status: DeliveryStatus; courierId: string | null; assignmentId: string | null }[]
      >`
        SELECT status, courier_id AS "courierId", assignment_id AS "assignmentId"
          FROM deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0];
      if (!d || d.courierId !== courierId || !d.assignmentId || d.status !== 'EN_ROUTE') {
        return null;
      }
      const c = await this.lockByAssignment(tx, d.assignmentId);
      if (!c || c.status !== 'ACTIVE' || handoverState(c, new Date()) !== 'ACTIVE') return null;
      if (this.matches(c, pin)) return null;
      const counted = await tx.$queryRaw<{ attempts: number; maxAttempts: number }[]>`
        UPDATE delivery_confirmations
           SET attempts = attempts + 1,
               status = CASE WHEN attempts + 1 >= max_attempts
                             THEN 'LOCKED'::"DeliveryConfirmationStatus" ELSE status END,
               updated_at = now()
         WHERE id = ${c.id}::uuid AND status = 'ACTIVE' AND attempts < max_attempts
        RETURNING attempts, max_attempts AS "maxAttempts"`;
      return counted[0] ?? null;
    });
    if (wrong) {
      const left = Math.max(0, wrong.maxAttempts - wrong.attempts);
      throw left === 0 ? refuse('PIN_LOCKED', 0) : refuse('PIN_INCORRECT', left);
    }
  }

  /**
   * Inside the delivered transaction, after the order and delivery rows are locked: a delivery
   * that needs a PIN must have a confirmed handover, or the correct, unexpired code now (then it
   * is confirmed here, so a failure later in the transaction undoes it). Throws otherwise.
   */
  async confirmAtDelivery(
    tx: TransactionClient,
    input: { deliveryId: string; assignmentId: string; courierId: string; pin: string | undefined },
  ): Promise<void> {
    const d = await tx.delivery.findUniqueOrThrow({
      where: { id: input.deliveryId },
      select: { pinRequired: true },
    });
    if (!d.pinRequired) return;
    const c = await this.lockByAssignment(tx, input.assignmentId);
    if (!c) throw refuse('PIN_NOT_ISSUED');
    if (c.status === 'CONFIRMED') return; // support confirmed the handover
    const refusal = pinRefusal(handoverState(c, new Date()));
    if (refusal) throw refuse(refusal);
    if (input.pin === undefined) throw refuse('PIN_REQUIRED', attemptsLeft(c));
    // Checked (and counted) just before, in tryCourierPin; a mismatch now means the customer
    // issued a new code in between. Not counted: this transaction rolls back.
    if (!this.matches(c, input.pin)) throw refuse('PIN_INCORRECT', attemptsLeft(c));
    await tx.deliveryConfirmation.update({
      where: { id: c.id },
      data: {
        status: 'CONFIRMED',
        method: 'PIN',
        confirmedAt: new Date(),
        confirmedBy: input.courierId,
      },
    });
  }

  /**
   * Support's list: deliveries in progress that need a PIN and whose handover is not confirmed
   * yet, locked ones first, then the longest waiting (at most 200). Never the code.
   */
  async pendingHandovers(marketId?: string): Promise<PendingHandoverView[]> {
    const LIMIT = 200;
    // Two queries, so the cap never drops a locked handover (locking just moved its updated_at
    // to now, which would put it last in one oldest-first list).
    const find = (statuses: ('PENDING' | 'ACTIVE' | 'LOCKED')[], take: number) =>
      this.prisma.deliveryConfirmation.findMany({
        where: {
          status: { in: statuses },
          delivery: {
            status: { in: [...ACTIVE_STATUSES] },
            ...(marketId ? { marketId } : {}),
          },
        },
        include: {
          delivery: { select: { orderId: true, storeId: true, status: true, courierId: true } },
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take,
      });
    const locked = await find(['LOCKED'], LIMIT);
    const rows =
      locked.length < LIMIT
        ? [...locked, ...(await find(['PENDING', 'ACTIVE'], LIMIT - locked.length))]
        : locked;
    const names = await this.merchants.storeNames(rows.map((r) => r.delivery.storeId));
    const numbers = await this.orderRefs.numbers(rows.map((r) => r.delivery.orderId));
    const now = new Date();
    return rows.map((c) => ({
      deliveryId: c.deliveryId,
      orderId: c.delivery.orderId,
      orderNumber: numbers.get(c.delivery.orderId) ?? '',
      storeName: names.get(c.delivery.storeId) ?? '',
      courierId: c.delivery.courierId,
      deliveryStatus: c.delivery.status,
      state: handoverState(c, now),
      attemptsLeft: attemptsLeft(c),
      updatedAt: c.updatedAt,
    }));
  }

  /**
   * Audited support fallback (D-025): staff confirm the handover after verifying the customer
   * another way (e.g. a call). The courier still records the cash with the delivered action;
   * there is no courier-side bypass.
   */
  async confirmBySupport(
    deliveryId: string,
    reason: string,
    actor: { userId: string; requestId: string | null },
  ): Promise<CourierHandoverView> {
    return this.prisma.$transaction(async (tx) => {
      const ref = await tx.delivery.findUnique({
        where: { id: deliveryId },
        select: { orderId: true },
      });
      if (!ref) {
        throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
      }
      await this.fulfilment.get().lockOrder(tx, ref.orderId);
      const rows = await tx.$queryRaw<
        {
          status: DeliveryStatus;
          pinRequired: boolean;
          assignmentId: string | null;
          courierId: string | null;
        }[]
      >`
        SELECT status, pin_required AS "pinRequired", assignment_id AS "assignmentId",
               courier_id AS "courierId"
          FROM deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0]!;
      if (!d.pinRequired) throw refuse('PIN_NOT_AVAILABLE');
      if (!d.assignmentId || !(ACTIVE_STATUSES as readonly string[]).includes(d.status)) {
        throw refuse('PIN_NOT_AVAILABLE');
      }
      const c = await this.lockByAssignment(tx, d.assignmentId);
      if (!c) throw refuse('PIN_NOT_AVAILABLE');
      if (c.status === 'CONFIRMED') throw refuse('HANDOVER_ALREADY_CONFIRMED');
      if (c.status === 'SUPERSEDED') throw refuse('PIN_NOT_AVAILABLE');
      await tx.deliveryConfirmation.update({
        where: { id: c.id },
        data: {
          status: 'CONFIRMED',
          method: 'SUPPORT',
          confirmedAt: new Date(),
          confirmedBy: actor.userId,
          supportReason: reason.trim(),
        },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'delivery.handover_confirmed_by_support',
          resourceType: 'delivery',
          resourceId: deliveryId,
          requestId: actor.requestId,
          metadata: {
            assignmentId: d.assignmentId,
            previousState: handoverState(c, new Date()),
            attempts: c.attempts,
            reason: reason.trim(),
          },
        },
        tx,
      );
      // The courier hears of it at once (in-app notification, live): the code field goes away.
      await this.outbox.append(tx, {
        eventType: 'delivery.handover_confirmed',
        aggregateType: 'delivery',
        aggregateId: deliveryId,
        payload: { deliveryId, orderId: ref.orderId, courierId: d.courierId, method: 'SUPPORT' },
      });
      return { state: 'CONFIRMED' as const, attemptsLeft: attemptsLeft(c) };
    });
  }

  /**
   * Support resolved a failed delivery as delivered later: that audited staff action is the D-025
   * fallback for a handover that needed the customer's code.
   */
  async confirmForResolution(
    tx: TransactionClient,
    assignmentId: string,
    input: { userId: string; reason: string },
  ): Promise<void> {
    const c = await this.lockByAssignment(tx, assignmentId);
    if (!c || c.status === 'CONFIRMED' || c.status === 'SUPERSEDED') return;
    await tx.deliveryConfirmation.update({
      where: { id: c.id },
      data: {
        status: 'CONFIRMED',
        method: 'SUPPORT',
        confirmedAt: new Date(),
        confirmedBy: input.userId,
        supportReason: input.reason.slice(0, 300),
      },
    });
  }

  private matches(c: ConfirmationRow, pin: string): boolean {
    return (
      c.pinHash !== null &&
      constantTimeEqualHex(hmacCode(this.env.OTP_HMAC_SECRET, pinHashContext(c.id), pin), c.pinHash)
    );
  }

  /** The current assignment's confirmation, while the delivery is in progress. */
  private async currentOf(
    db: TransactionClient | PrismaService,
    d: { id: string; status: DeliveryStatus; assignmentId: string | null },
    lock = false,
  ): Promise<ConfirmationRow | null> {
    if (!d.assignmentId || !(ACTIVE_STATUSES as readonly string[]).includes(d.status)) return null;
    if (lock) return this.lockByAssignment(db as TransactionClient, d.assignmentId);
    const c = await db.deliveryConfirmation.findUnique({ where: { assignmentId: d.assignmentId } });
    return c && c.deliveryId === d.id ? c : null;
  }

  private async lockByAssignment(
    tx: TransactionClient,
    assignmentId: string,
  ): Promise<ConfirmationRow | null> {
    const rows = await tx.$queryRaw<ConfirmationRow[]>`
      SELECT id, delivery_id AS "deliveryId", assignment_id AS "assignmentId",
             customer_id AS "customerId", status, pin_hash AS "pinHash",
             expires_at AS "expiresAt", attempts, max_attempts AS "maxAttempts",
             validity_minutes AS "validityMinutes", issue_count AS "issueCount",
             max_issues AS "maxIssues"
        FROM delivery_confirmations WHERE assignment_id = ${assignmentId}::uuid FOR UPDATE`;
    return rows[0] ?? null;
  }
}

function none(pinRequired: boolean): CustomerPinView {
  return {
    pinRequired,
    confirmationId: null,
    state: null,
    expiresAt: null,
    attemptsLeft: null,
    issuesLeft: null,
  };
}
