import { Injectable } from '@nestjs/common';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { InventoryService } from '../../inventory/inventory.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { MerchantQueries, type WindowView } from '../../merchants/merchants.public.js';
import { CashPostingsService, PaymentsService } from '../../payments/payments.public.js';
import {
  ACTIVE_STATUSES,
  assertMove,
  type DeliveryStatus,
  deliveryStateConflict,
} from '../domain/delivery-state.js';
import { changeFor } from '../domain/change.js';
import { custodyOf } from '../domain/delivery-leg.js';
import { type CourierHandoverView, DeliveryPinService } from './delivery-pin.service.js';
import { CourierAdditionsService } from './courier-additions.service.js';
import { CourierContactService } from './courier-contact.service.js';
import { DispatchService } from './dispatch.service.js';
import { type ArrivalDue, FulfilmentRegistry } from './fulfilment-port.js';
import { OrderParties } from '../../ordering/ordering.public.js';

export type CourierAction =
  'arrived' | 'picked-up' | 'departed' | 'delivered' | 'release' | 'failed';

/** D-009 causes of a failed delivery after pickup. */
export const INCIDENT_CAUSES = [
  'CUSTOMER_UNREACHABLE',
  'INCORRECT_ADDRESS',
  'CUSTOMER_REFUSED',
  'COURIER_PROBLEM',
  'MERCHANT_ERROR',
  'GOODS_DAMAGED_OR_MISSING',
  'PLATFORM_FAILURE',
  'SAFETY_INCIDENT',
] as const;
export type IncidentCause = (typeof INCIDENT_CAUSES)[number];

export interface ActionBody {
  expectedStatus?: DeliveryStatus;
  /** delivered: cash kept after any change was returned (minor units). */
  collectedMinor?: string;
  changeReturnedMinor?: string;
  /** delivered: the customer disputes the amount (opens a discrepancy). */
  disputed?: boolean;
  /** release: why the courier gives the delivery back before pickup. */
  reason?: string;
  /** delivered: the customer's code, when the delivery needs a PIN (D-025). */
  pin?: string;
  /** failed: D-009 cause, documented contact attempts and a note. */
  cause?: IncidentCause;
  contactAttempts?: number;
  note?: string;
}

export interface ActionResult {
  deliveryId: string;
  from: DeliveryStatus;
  to: DeliveryStatus;
  version: number;
  collectionOutcome?: string;
}

/** The courier's current delivery, with customer details only during the assignment (D-023). */
export interface CurrentDeliveryView {
  deliveryId: string;
  /** For a support ticket about this delivery (T-SUPPORT-002). */
  orderId: string;
  orderNumber: string;
  status: DeliveryStatus;
  version: number;
  orderStatus: string;
  storeName: string;
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  customer: {
    name: string | null;
    phone: string;
    addressLabel: string;
    addressDetails: string;
    courierNotes: string | null;
    deliveryInstructions: string[];
  };
  items: { name: string; quantity: number }[];
  cashToCollectMinor: string;
  paymentMethod: 'CASH' | 'ONLINE';
  /** The note the customer said they will pay with, while it still covers the total. */
  customerPaysWithMinor: string | null;
  /** Change to bring for that note; null when not said. */
  changeNeededMinor: string | null;
  currency: string;
  /** Minor digits of [currency], so the app formats and parses cash without guessing. */
  currencyExponent: number;
  /** The courier's pay for this delivery, fixed at acceptance (D-011); null for old ones. */
  payoutMinor: string | null;
  /** STORE: a delivery for the courier's own merchant, whose cash is the merchant's (D-012). */
  leg: 'STORE' | 'PLATFORM';
  employerName: string | null;
  /** D-025: the handover needs the customer's code. The code itself is never sent here. */
  pinRequired: boolean;
  /** Handover confirmation state (deliveries that need a PIN), or null. */
  handover: CourierHandoverView | null;
  /** Set when the order is for a later time (T-ORDER-011). */
  deliveryWindow: WindowView | null;
  /** When the customer expects it (D-175). */
  arrival: ArrivalDue | null;
  /** Messages with the customer (D-172). */
  messages: { chat: boolean; unread: number };
}

const TARGET: Record<CourierAction, DeliveryStatus> = {
  arrived: 'AT_STORE',
  'picked-up': 'PICKED_UP',
  departed: 'EN_ROUTE',
  delivered: 'DELIVERED',
  release: 'SEARCHING',
  failed: 'FAILED',
};

const notFound = () =>
  new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');

/**
 * Courier actions (T-DELIVERY-005, T-PAY-CASH-002; matrix rows 13–14). Each action is idempotent
 * by key, sends the status the app showed (`expectedStatus`), and must come from the holder of the
 * CURRENT assignment (409 ASSIGNMENT_NOT_CURRENT after a release or reassignment). Locks: order,
 * then delivery. Pickup requires the order READY and commits stock; delivery records the cash
 * collection and completes the order in the same transaction.
 */
@Injectable()
export class CourierDeliveryService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxWriter,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentsService,
    private readonly postings: CashPostingsService,
    private readonly dispatch: DispatchService,
    private readonly merchants: MerchantQueries,
    private readonly policies: PolicyResolver,
    private readonly markets: MarketQueries,
    private readonly pins: DeliveryPinService,
    private readonly additions: CourierAdditionsService,
    private readonly contact: CourierContactService,
  ) {}

  async current(courierId: string): Promise<CurrentDeliveryView | null> {
    const d = await this.prisma.delivery.findFirst({
      where: { courierId, status: { in: [...ACTIVE_STATUSES] } },
    });
    if (!d) return null;
    const details = await this.fulfilment.get().handover(this.prisma, d.orderId);
    const names = await this.merchants.storeNames([d.storeId]);
    const market = await this.markets.get(d.marketId);
    const employer = d.leg === 'STORE' ? await this.merchants.storeContext(d.storeId) : null;
    const employerName = employer
      ? ((await this.merchants.merchantNames([employer.merchantId])).get(employer.merchantId) ??
        null)
      : null;
    const assignment = d.assignmentId
      ? await this.prisma.deliveryAssignment.findUnique({
          where: { id: d.assignmentId },
          select: { payoutMinor: true },
        })
      : null;
    return {
      deliveryId: d.id,
      orderId: d.orderId,
      orderNumber: (await this.orderRefs.numbers([d.orderId])).get(d.orderId) ?? '',
      status: d.status,
      version: d.version,
      orderStatus: details.orderStatus,
      storeName: names.get(d.storeId) ?? '',
      pickup: { lat: d.pickupLat, lng: d.pickupLng },
      dropoff: { lat: d.dropoffLat, lng: d.dropoffLng },
      customer: {
        name: details.contactName,
        phone: details.contactPhone,
        addressLabel: details.addressLabel,
        addressDetails: details.addressDetails,
        courierNotes: details.courierNotes,
        deliveryInstructions: details.deliveryInstructions,
      },
      items: details.items,
      cashToCollectMinor: d.expectedCashMinor.toString(),
      paymentMethod: details.paymentMethod,
      ...changeFor(
        details.customerPaysWithMinor,
        d.expectedCashMinor,
        details.originalPayableMinor,
      ),
      currency: d.currency,
      currencyExponent: market?.currencyExponent ?? 0,
      payoutMinor: assignment?.payoutMinor?.toString() ?? null,
      leg: d.leg,
      employerName,
      pinRequired: d.pinRequired,
      deliveryWindow: details.deliveryWindow,
      arrival: details.arrival,
      messages: await this.contact.forCourier(d),
      handover:
        d.pinRequired && d.assignmentId ? await this.pins.courierView(d.id, d.assignmentId) : null,
    };
  }

  async act(
    courierId: string,
    deliveryId: string,
    action: CourierAction,
    body: ActionBody,
    key: string,
  ): Promise<ActionResult> {
    // D-025: a wrong code is counted in its own transaction first (this request then fails and
    // its transaction would roll a count back). The code is never part of a stored response.
    if (action === 'delivered') await this.pins.tryCourierPin(courierId, deliveryId, body.pin);
    const result = await this.idempotency.execute<ActionResult>(
      {
        scope: `user:${courierId}`,
        operation: `POST /api/v1/courier/deliveries/${deliveryId}/${action}`,
        key,
        requestHash: hashRequest(body),
      },
      async (tx) => ({
        status: 200,
        body: await this.actInTx(tx, courierId, deliveryId, action, body),
      }),
    );
    if (action === 'release') await this.dispatch.offerNextSafely(deliveryId);
    return result.body;
  }

  private async actInTx(
    tx: TransactionClient,
    courierId: string,
    deliveryId: string,
    action: CourierAction,
    body: ActionBody,
  ): Promise<ActionResult> {
    const ref = await tx.delivery.findUnique({
      where: { id: deliveryId },
      select: { orderId: true },
    });
    if (!ref) throw notFound();
    const mine = await tx.deliveryAssignment.findFirst({
      where: { deliveryId, courierId },
      orderBy: { assignedAt: 'desc' },
    });
    if (!mine) throw notFound(); // never this courier's delivery: same answer as unknown

    const orderStatus = await this.fulfilment.get().lockOrder(tx, ref.orderId);
    const rows = await tx.$queryRaw<
      { status: DeliveryStatus; version: number; assignmentId: string | null }[]
    >`
      SELECT status, version, assignment_id AS "assignmentId" FROM deliveries
       WHERE id = ${deliveryId}::uuid FOR UPDATE`;
    const d = rows[0]!;
    if (mine.status !== 'ACTIVE' || d.assignmentId !== mine.id) {
      throw new DomainError(
        'CONFLICT',
        'ASSIGNMENT_NOT_CURRENT',
        'This delivery is no longer assigned to you.',
      );
    }
    const to = TARGET[action];
    if (body.expectedStatus && body.expectedStatus !== d.status) {
      throw deliveryStateConflict(d.status, to);
    }
    if (action === 'release' && !['ASSIGNED', 'AT_STORE'].includes(d.status)) {
      throw new DomainError(
        'CONFLICT',
        'RELEASE_NOT_ALLOWED',
        'After pickup only support can reassign a delivery.',
      );
    }
    assertMove(d.status, to);
    if (action === 'picked-up' && orderStatus !== 'READY') {
      throw new DomainError(
        'CONFLICT',
        'ORDER_NOT_READY',
        'The store has not marked the order ready yet.',
        [{ field: 'orderStatus', issue: orderStatus }],
      );
    }

    if (action === 'failed') await this.checkFailure(tx, deliveryId, d.status, body);

    let collectionOutcome: string | undefined;
    if (action === 'delivered') {
      // The PIN confirms the handover only; the cash below is its own check (D-025).
      await this.pins.confirmAtDelivery(tx, {
        deliveryId,
        assignmentId: mine.id,
        courierId,
        pin: body.pin,
      });
      const online = await this.payments.isOnlineOrder(tx, ref.orderId);
      const collected = online ? null : parseMinor(body.collectedMinor, 'collectedMinor');
      if (!online && collected === null) {
        throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Enter the cash collected.', [
          { field: 'collectedMinor', issue: 'required for cash deliveries' },
        ]);
      }
      if (collected !== null) {
        const recorded = await this.payments.recordCashCollection(tx, {
          orderId: ref.orderId,
          courierId,
          collectedMinor: collected,
          changeReturnedMinor: parseMinor(body.changeReturnedMinor, 'changeReturnedMinor'),
          disputed: body.disputed === true,
          custody: custodyOf(mine.leg),
        });
        collectionOutcome = recorded.outcome;
      }
    }

    const version = d.version + 1;
    if (action === 'release') {
      await tx.deliveryAssignment.update({
        where: { id: mine.id },
        data: {
          status: 'RELEASED',
          endedAt: new Date(),
          endReason: body.reason?.trim() || 'COURIER_RELEASED',
        },
      });
      await this.pins.supersedeLive(tx, deliveryId);
      await tx.$executeRaw`
        UPDATE deliveries SET status = 'SEARCHING', courier_id = NULL, assignment_id = NULL,
               version = ${version}, updated_at = now()
         WHERE id = ${deliveryId}::uuid`;
    } else {
      await tx.$executeRaw`
        UPDATE deliveries SET status = ${to}::"DeliveryStatus", version = ${version}, updated_at = now()
         WHERE id = ${deliveryId}::uuid`;
    }
    if (action === 'picked-up') {
      await this.inventory.commit(tx, ref.orderId);
      // Waiting at the branch beyond the grace period earns pay where Finance set a rate (T-DELIVERY-012).
      await this.additions.recordWaiting(tx, deliveryId, courierId);
    }
    if (action === 'failed') {
      // The courier keeps custody (assignment stays ACTIVE) and the cash stays EXPECTED until
      // support resolves the incident (D-009); stock is never put back automatically.
      await tx.deliveryIncident.create({
        data: {
          deliveryId,
          cause: body.cause!,
          reportedBy: courierId,
          contactAttempts: body.contactAttempts ?? 0,
          note: body.note?.trim() || null,
        },
      });
    }
    if (action === 'delivered') {
      await tx.deliveryAssignment.update({
        where: { id: mine.id },
        data: { status: 'COMPLETED', endedAt: new Date(), endReason: 'DELIVERED' },
      });
      // D-011: the pay fixed at acceptance is now owed to the courier (books, same transaction).
      const market = await tx.delivery.findUniqueOrThrow({
        where: { id: deliveryId },
        select: { marketId: true, currency: true },
      });
      await this.postings.postPayoutAccrued(tx, {
        assignmentId: mine.id,
        deliveryId,
        courierId,
        marketId: market.marketId,
        currency: market.currency,
        payoutMinor: mine.payoutMinor,
      });
      await this.fulfilment.get().complete(tx, ref.orderId, courierId, mine.leg);
    }
    await tx.deliveryStatusHistory.create({
      data: {
        deliveryId,
        fromStatus: d.status,
        toStatus: to,
        actorType: 'COURIER',
        actorId: courierId,
        reasonCode:
          action === 'release'
            ? body.reason?.trim() || 'COURIER_RELEASED'
            : action === 'failed'
              ? (body.cause ?? null)
              : null,
      },
    });
    await this.outbox.append(tx, {
      eventType: `delivery.${to.toLowerCase()}`,
      aggregateType: 'delivery',
      aggregateId: deliveryId,
      aggregateVersion: BigInt(version),
      payload: { deliveryId, orderId: ref.orderId, from: d.status, to, courierId },
    });
    return {
      deliveryId,
      from: d.status,
      to,
      version,
      ...(collectionOutcome ? { collectionOutcome } : {}),
    };
  }

  /**
   * D-009: a failure needs a cause; an unreachable customer needs the documented contact attempts
   * and the waiting time since the courier set off (server clock). Safety incidents are exempt.
   */
  private async checkFailure(
    tx: TransactionClient,
    deliveryId: string,
    status: DeliveryStatus,
    body: ActionBody,
  ): Promise<void> {
    if (!body.cause || !(INCIDENT_CAUSES as readonly string[]).includes(body.cause)) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Choose what went wrong.', [
        { field: 'cause', issue: INCIDENT_CAUSES.join(', ') },
      ]);
    }
    if (body.cause !== 'CUSTOMER_UNREACHABLE') return;
    const where = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { marketId: true, serviceAreaId: true },
    });
    const rule = await this.policies.require(
      'delivery.unreachable',
      { marketId: where.marketId, serviceAreaId: where.serviceAreaId },
      tx,
    );
    const attempts = body.contactAttempts ?? 0;
    if (attempts < rule.minContactAttempts) {
      throw new DomainError(
        'RULE_VIOLATION',
        'CONTACT_ATTEMPTS_REQUIRED',
        'Try to reach the customer first.',
        [
          {
            field: 'contactAttempts',
            issue: `at least ${rule.minContactAttempts}`,
          },
        ],
      );
    }
    // A custody transfer while EN_ROUTE writes its own EN_ROUTE history row, so the new courier
    // waits from the transfer, not from when the previous courier set off.
    const rows = await tx.$queryRaw<{ waited: number | null }[]>`
      SELECT (EXTRACT(EPOCH FROM now() - max(created_at)) / 60)::float8 AS waited
        FROM delivery_status_history
       WHERE delivery_id = ${deliveryId}::uuid AND to_status = 'EN_ROUTE'`;
    const waited = status === 'EN_ROUTE' ? (rows[0]?.waited ?? 0) : 0;
    if (waited < rule.waitMinutes) {
      throw new DomainError(
        'RULE_VIOLATION',
        'WAIT_REQUIRED',
        `Wait at least ${rule.waitMinutes} minutes for the customer.`,
        [{ field: 'waitedMinutes', issue: String(Math.floor(waited)) }],
      );
    }
  }
}

function parseMinor(value: string | undefined, field: string): bigint | null {
  if (value === undefined || value === null || value === '') return null;
  if (!/^[0-9]{1,16}$/.test(value)) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'The amount is not valid.', [
      { field, issue: 'digits only (minor units)' },
    ]);
  }
  return BigInt(value);
}
