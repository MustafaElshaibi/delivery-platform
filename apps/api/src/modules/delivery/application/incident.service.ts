import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MembershipAccess, MerchantQueries } from '../../merchants/merchants.public.js';
import { PaymentsService } from '../../payments/payments.public.js';
import { CourierAdditionsService } from './courier-additions.service.js';
import { DeliveryPinService } from './delivery-pin.service.js';
import { FulfilmentRegistry } from './fulfilment-port.js';

export type ResolutionValue = 'RETURNED_TO_STORE' | 'DISPOSED' | 'LOST';
export type ResponsiblePartyValue =
  'CUSTOMER' | 'COURIER' | 'MERCHANT' | 'PLATFORM' | 'UNDETERMINED';

export interface IncidentView {
  id: string;
  deliveryId: string;
  orderId: string;
  storeId: string;
  storeName: string;
  courierId: string | null;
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
  storeId: string;
  storeName: string;
  status: string;
  offersMade: number;
  escalationReason: string | null;
  escalatedAt: Date | null;
  searchingSince: Date | null;
}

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
    private readonly prisma: PrismaService,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly payments: PaymentsService,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
    private readonly access: MembershipAccess,
    private readonly merchants: MerchantQueries,
    private readonly pins: DeliveryPinService,
    private readonly additions: CourierAdditionsService,
  ) {}

  async list(status?: 'OPEN' | 'RESOLVED'): Promise<IncidentView[]> {
    const rows = await this.prisma.deliveryIncident.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { delivery: { select: { orderId: true, storeId: true, courierId: true } } },
    });
    const names = await this.merchants.storeNames(rows.map((r) => r.delivery.storeId));
    return rows.map((r) => view(r, names));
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
    return rows.map((d) => ({
      deliveryId: d.id,
      orderId: d.orderId,
      storeId: d.storeId,
      storeName: names.get(d.storeId) ?? '',
      status: d.status,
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
      include: { delivery: { select: { orderId: true, storeId: true, courierId: true } } },
    });
    if (!incident) throw notFound();
    await this.access.forStore(principal.userId, incident.delivery.storeId, 'orders.handle', {
      write: true,
    });
    await this.prisma.deliveryIncident.updateMany({
      where: { id: incident.id, storeConfirmedAt: null },
      data: { storeConfirmedAt: new Date(), storeConfirmedBy: principal.userId },
    });
    return this.viewOne(incident.id);
  }

  async resolve(
    incidentId: string,
    input: { resolution: ResolutionValue; responsibleParty: ResponsiblePartyValue; note: string },
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<IncidentView> {
    const note = input.note.trim();
    if (note.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Describe the resolution.');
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

  private async viewOne(incidentId: string): Promise<IncidentView> {
    const row = await this.prisma.deliveryIncident.findUniqueOrThrow({
      where: { id: incidentId },
      include: { delivery: { select: { orderId: true, storeId: true, courierId: true } } },
    });
    return view(row, await this.merchants.storeNames([row.delivery.storeId]));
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
    delivery: { orderId: string; storeId: string; courierId: string | null };
  },
  storeNames: Map<string, string>,
): IncidentView {
  return {
    id: i.id,
    deliveryId: i.deliveryId,
    orderId: i.delivery.orderId,
    storeId: i.delivery.storeId,
    storeName: storeNames.get(i.delivery.storeId) ?? '',
    courierId: i.delivery.courierId,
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
