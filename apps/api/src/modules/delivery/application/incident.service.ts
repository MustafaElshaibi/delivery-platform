import { Injectable } from '@nestjs/common';
import { custodyOf } from '../domain/delivery-leg.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MembershipAccess, MerchantQueries } from '../../merchants/merchants.public.js';
import { CashPostingsService, PaymentsService } from '../../payments/payments.public.js';
import { CourierAdditionsService } from './courier-additions.service.js';
import { DeliveryPinService } from './delivery-pin.service.js';
import { FulfilmentRegistry } from './fulfilment-port.js';
import { OrderParties } from '../../ordering/ordering.public.js';

export type ResolutionValue =
  'RETURNED_TO_STORE' | 'DISPOSED' | 'LOST' | 'DELIVERED_LATER_BY_SUPPORT';

export interface ResolutionInput {
  resolution: ResolutionValue;
  responsibleParty: ResponsiblePartyValue;
  note: string;
  /** DELIVERED_LATER_BY_SUPPORT only: the cash the courier kept, as in `delivered`. */
  collectedMinor?: string;
  changeReturnedMinor?: string;
  disputed?: boolean;
}
export type ResponsiblePartyValue =
  'CUSTOMER' | 'COURIER' | 'MERCHANT' | 'PLATFORM' | 'UNDETERMINED';

export interface IncidentView {
  id: string;
  deliveryId: string;
  orderId: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  courierId: string | null;
  /** Cash that was to be collected (support enters it for a delivery made later). */
  expectedCashMinor: string;
  currency: string;
  currencyExponent: number;
  cause: string;
  status: string;
  contactAttempts: number;
  note: string | null;
  storeConfirmedAt: Date | null;
  resolution: string | null;
  responsibleParty: string | null;
  resolutionNote: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

export interface EscalatedDeliveryView {
  deliveryId: string;
  orderId: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  status: string;
  mode: string;
  /** Whose couriers it is offered to now (D-014). */
  leg: string;
  version: number;
  offersMade: number;
  escalationReason: string | null;
  escalatedAt: Date | null;
  searchingSince: Date | null;
}

const DELIVERY_FIELDS = {
  orderId: true,
  storeId: true,
  courierId: true,
  marketId: true,
  currency: true,
  expectedCashMinor: true,
} as const;

const notFound = () =>
  new DomainError('NOT_FOUND', 'INCIDENT_NOT_FOUND', 'This incident does not exist.');

/**
 * Failed deliveries after pickup (T-DELIVERY-007, D-009). The branch confirms goods came back;
 * support resolves with the outcome and the responsible party (never the platform automatically).
 * Resolution, in one transaction: incident RESOLVED, delivery RETURNED (confirmed return only),
 * cash NOT_COLLECTED, assignment closed, order FULFILLMENT_FAILED. Nothing returns to sellable
 * stock automatically; compensation follows reviewed policies (none approved yet).
 */
@Injectable()
export class IncidentService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly payments: PaymentsService,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
    private readonly access: MembershipAccess,
    private readonly merchants: MerchantQueries,
    private readonly pins: DeliveryPinService,
    private readonly additions: CourierAdditionsService,
    private readonly postings: CashPostingsService,
    private readonly markets: MarketQueries,
  ) {}

  async list(status?: 'OPEN' | 'RESOLVED'): Promise<IncidentView[]> {
    const rows = await this.prisma.deliveryIncident.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { delivery: { select: DELIVERY_FIELDS } },
    });
    const names = await this.merchants.storeNames(rows.map((r) => r.delivery.storeId));
    const exponents = await this.exponentsOf(rows.map((r) => r.delivery.marketId));
    const numbers = await this.orderRefs.numbers(rows.map((r) => r.delivery.orderId));
    return rows.map((r) => view(r, names, exponents, numbers));
  }

  async escalated(marketId?: string): Promise<EscalatedDeliveryView[]> {
    const rows = await this.prisma.delivery.findMany({
      where: {
        escalatedAt: { not: null },
        status: { in: ['SEARCHING', 'PENDING'] },
        ...(marketId ? { marketId } : {}),
      },
      orderBy: { escalatedAt: 'asc' },
      take: 200,
    });
    const names = await this.merchants.storeNames(rows.map((d) => d.storeId));
    const numbers = await this.orderRefs.numbers(rows.map((d) => d.orderId));
    return rows.map((d) => ({
      deliveryId: d.id,
      orderId: d.orderId,
      orderNumber: numbers.get(d.orderId) ?? '',
      storeId: d.storeId,
      storeName: names.get(d.storeId) ?? '',
      status: d.status,
      mode: d.mode,
      leg: d.leg,
      version: d.version,
      offersMade: d.offersMade,
      escalationReason: d.escalationReason,
      escalatedAt: d.escalatedAt,
      searchingSince: d.searchingSince,
    }));
  }

  /**
   * The branch received the goods back (orders.handle in the order's branch). A repeated
   * confirmation changes nothing: the first confirmation (time and person) is kept.
   */
  async confirmReturn(principal: Principal, orderId: string): Promise<IncidentView> {
    const incident = await this.prisma.deliveryIncident.findFirst({
      where: { delivery: { orderId }, status: 'OPEN' },
      include: { delivery: { select: DELIVERY_FIELDS } },
    });
    if (!incident) throw notFound();
    await this.access.forStore(principal, incident.delivery.storeId, 'orders.handle', {
      write: true,
      notFound,
    });
    await this.prisma.deliveryIncident.updateMany({
      where: { id: incident.id, storeConfirmedAt: null },
      data: { storeConfirmedAt: new Date(), storeConfirmedBy: principal.userId },
    });
    return this.viewOne(incident.id);
  }

  async resolve(
    incidentId: string,
    input: ResolutionInput,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<IncidentView> {
    const note = input.note.trim();
    if (note.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Describe the resolution.');
    }
    const deliveredLater = input.resolution === 'DELIVERED_LATER_BY_SUPPORT';
    const cashFields = [input.collectedMinor, input.changeReturnedMinor, input.disputed];
    if (!deliveredLater && cashFields.some((v) => v !== undefined)) {
      throw new DomainError(
        'INVALID_INPUT',
        'VALIDATION_FAILED',
        'Cash is recorded only for a delivery made later.',
        [{ field: 'collectedMinor', issue: 'only for DELIVERED_LATER_BY_SUPPORT' }],
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const incident = await tx.deliveryIncident.findUnique({
        where: { id: incidentId },
        include: { delivery: true },
      });
      if (!incident) throw notFound();
      const port = this.fulfilment.get();
      await port.lockOrder(tx, incident.delivery.orderId);
      const rows = await tx.$queryRaw<
        { status: string; version: number; assignmentId: string | null }[]
      >`
        SELECT status, version, assignment_id AS "assignmentId" FROM deliveries
         WHERE id = ${incident.deliveryId}::uuid FOR UPDATE`;
      if (input.resolution === 'RETURNED_TO_STORE' && !incident.storeConfirmedAt) {
        throw new DomainError(
          'CONFLICT',
          'RETURN_NOT_CONFIRMED',
          'The branch has not confirmed receiving the goods yet.',
        );
      }
      if (deliveredLater && incident.storeConfirmedAt) {
        throw new DomainError(
          'CONFLICT',
          'RETURN_ALREADY_CONFIRMED',
          'The branch confirmed the goods are back, so they were not delivered.',
        );
      }
      const locked = await tx.deliveryIncident.updateMany({
        where: { id: incidentId, status: 'OPEN' },
        data: {
          status: 'RESOLVED',
          resolution: input.resolution,
          responsibleParty: input.responsibleParty,
          resolutionNote: note,
          resolvedBy: actor.principal.userId,
          resolvedAt: new Date(),
        },
      });
      if (locked.count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'INCIDENT_ALREADY_RESOLVED',
          'This incident is resolved.',
        );
      }
      if (input.resolution === 'RETURNED_TO_STORE') {
        const version = rows[0]!.version + 1;
        await tx.$executeRaw`
          UPDATE deliveries SET status = 'RETURNED', version = ${version}, updated_at = now()
           WHERE id = ${incident.deliveryId}::uuid`;
        await tx.deliveryStatusHistory.create({
          data: {
            deliveryId: incident.deliveryId,
            fromStatus: 'FAILED',
            toStatus: 'RETURNED',
            actorType: 'SUPPORT',
            actorId: actor.principal.userId,
            reasonCode: 'RETURNED_TO_STORE',
          },
        });
      }
      if (deliveredLater) {
        await this.completeLater(tx, incident.delivery, rows[0]?.assignmentId ?? null, input, {
          userId: actor.principal.userId,
          note,
        });
      } else {
        if (rows[0]?.assignmentId) {
          await tx.deliveryAssignment.updateMany({
            where: { id: rows[0].assignmentId, status: 'ACTIVE' },
            data: {
              status: 'COMPLETED',
              endedAt: new Date(),
              endReason: `INCIDENT_${input.resolution}`,
            },
          });
        }
        await this.pins.supersedeLive(tx, incident.deliveryId);
        // A failure that is not the courier's fault, and the trip back, earn pay where a rate is set.
        await this.additions.recordForResolution(tx, incident.deliveryId, {
          resolution: input.resolution,
          responsibleParty: input.responsibleParty,
        });
        await this.payments.markCashNotCollected(tx, incident.delivery.orderId, incident.cause);
        await port.fail(tx, incident.delivery.orderId, incident.cause, actor.principal.userId);
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'delivery.incident_resolved',
          resourceType: 'delivery',
          resourceId: incident.deliveryId,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            incidentId,
            cause: incident.cause,
            resolution: input.resolution,
            responsibleParty: input.responsibleParty,
          },
        },
        tx,
      );
      await this.outbox.append(tx, {
        eventType: 'delivery.incident_resolved',
        aggregateType: 'delivery',
        aggregateId: incident.deliveryId,
        payload: { deliveryId: incident.deliveryId, incidentId, resolution: input.resolution },
      });
    });
    return this.viewOne(incidentId);
  }

  /**
   * The courier holding the goods handed them over after all: the same effects as `delivered`
   * (cash collection by that courier, assignment completed, pay accrued, order COMPLETED), recorded
   * by support. The delivery itself stays FAILED, like the other resolutions without a return.
   */
  private async completeLater(
    tx: TransactionClient,
    delivery: {
      id: string;
      orderId: string;
      marketId: string;
      currency: string;
      expectedCashMinor: bigint;
    },
    assignmentId: string | null,
    input: ResolutionInput,
    actor: { userId: string; note: string },
  ): Promise<void> {
    const assignment = assignmentId
      ? await tx.deliveryAssignment.findFirst({ where: { id: assignmentId, status: 'ACTIVE' } })
      : null;
    if (!assignment) {
      throw new DomainError(
        'CONFLICT',
        'ASSIGNMENT_NOT_CURRENT',
        'No courier holds the goods of this delivery.',
      );
    }
    await this.pins.confirmForResolution(tx, assignment.id, {
      userId: actor.userId,
      reason: actor.note,
    });
    if (delivery.expectedCashMinor > 0n) {
      if (input.collectedMinor === undefined) {
        throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Enter the cash collected.', [
          { field: 'collectedMinor', issue: 'required for cash deliveries' },
        ]);
      }
      await this.payments.recordCashCollection(tx, {
        orderId: delivery.orderId,
        courierId: assignment.courierId,
        collectedMinor: BigInt(input.collectedMinor),
        changeReturnedMinor:
          input.changeReturnedMinor === undefined ? null : BigInt(input.changeReturnedMinor),
        disputed: input.disputed === true,
        custody: custodyOf(assignment.leg),
      });
    }
    await tx.deliveryAssignment.update({
      where: { id: assignment.id },
      data: { status: 'COMPLETED', endedAt: new Date(), endReason: 'DELIVERED' },
    });
    await this.postings.postPayoutAccrued(tx, {
      assignmentId: assignment.id,
      deliveryId: delivery.id,
      courierId: assignment.courierId,
      marketId: delivery.marketId,
      currency: delivery.currency,
      payoutMinor: assignment.payoutMinor,
    });
    await this.fulfilment.get().complete(tx, delivery.orderId, actor.userId, assignment.leg);
  }

  private async viewOne(incidentId: string): Promise<IncidentView> {
    const row = await this.prisma.deliveryIncident.findUniqueOrThrow({
      where: { id: incidentId },
      include: { delivery: { select: DELIVERY_FIELDS } },
    });
    return view(
      row,
      await this.merchants.storeNames([row.delivery.storeId]),
      await this.exponentsOf([row.delivery.marketId]),
      await this.orderRefs.numbers([row.delivery.orderId]),
    );
  }

  private async exponentsOf(marketIds: string[]): Promise<Map<string, number>> {
    const exponents = new Map<string, number>();
    for (const id of new Set(marketIds)) {
      exponents.set(id, (await this.markets.get(id))?.currencyExponent ?? 0);
    }
    return exponents;
  }
}

function view(
  i: {
    id: string;
    deliveryId: string;
    cause: string;
    status: string;
    contactAttempts: number;
    note: string | null;
    storeConfirmedAt: Date | null;
    resolution: string | null;
    responsibleParty: string | null;
    resolutionNote: string | null;
    resolvedAt: Date | null;
    createdAt: Date;
    delivery: {
      orderId: string;
      storeId: string;
      courierId: string | null;
      marketId: string;
      currency: string;
      expectedCashMinor: bigint;
    };
  },
  storeNames: Map<string, string>,
  exponents: Map<string, number>,
  numbers: Map<string, string>,
): IncidentView {
  return {
    id: i.id,
    deliveryId: i.deliveryId,
    orderId: i.delivery.orderId,
    orderNumber: numbers.get(i.delivery.orderId) ?? '',
    storeId: i.delivery.storeId,
    storeName: storeNames.get(i.delivery.storeId) ?? '',
    courierId: i.delivery.courierId,
    expectedCashMinor: i.delivery.expectedCashMinor.toString(),
    currency: i.delivery.currency,
    currencyExponent: exponents.get(i.delivery.marketId) ?? 0,
    cause: i.cause,
    status: i.status,
    contactAttempts: i.contactAttempts,
    note: i.note,
    storeConfirmedAt: i.storeConfirmedAt,
    resolution: i.resolution,
    responsibleParty: i.responsibleParty,
    resolutionNote: i.resolutionNote,
    resolvedAt: i.resolvedAt,
    createdAt: i.createdAt,
  };
}
