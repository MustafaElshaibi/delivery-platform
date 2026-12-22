import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { AccountQueries } from '../../identity/identity.public.js';
import { PaymentsService } from '../../payments/payments.public.js';
import type { DeliveryStatus } from '../domain/delivery-state.js';
import { DeliveryPinService } from './delivery-pin.service.js';
import { DispatchService } from './dispatch.service.js';
import { FulfilmentRegistry } from './fulfilment-port.js';

export interface CustodyTransferView {
  id: string;
  deliveryId: string;
  fromCourierId: string;
  fromCourierName: string;
  toCourierId: string;
  toCourierName: string;
  deliveryStatus: string;
  paymentStatus: string | null;
  expectedCashMinor: string;
  currency: string;
  reason: string;
  evidence: string;
  recordedBy: string;
  createdAt: Date;
}

const CUSTODY_STATUSES: readonly DeliveryStatus[] = ['PICKED_UP', 'EN_ROUTE'];

/**
 * Reassignment after pickup (T-DELIVERY-007, D-008): authorised staff only, after the couriers
 * handed the goods over, with an append-only custody record. The delivery keeps its status; the
 * previous assignment ends as TRANSFERRED (that courier loses access at once, D-023) and the new
 * courier must be as eligible as for a manual assignment. No cash has been collected for the
 * delivery yet, so only the amount still to collect moves with it.
 *
 * Locks, in order: the order, the delivery, the new courier.
 */
@Injectable()
export class CustodyTransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly dispatch: DispatchService,
    private readonly pins: DeliveryPinService,
    private readonly payments: PaymentsService,
    private readonly accounts: AccountQueries,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
  ) {}

  async reassign(
    deliveryId: string,
    input: { courierId: string; expectedAssignmentId: string; reason: string; evidence: string },
    actor: { userId: string; requestId: string | null },
  ): Promise<CustodyTransferView> {
    const reason = input.reason.trim();
    const evidence = input.evidence.trim();
    if (reason.length < 3 || evidence.length < 3) {
      throw new DomainError(
        'INVALID_INPUT',
        'REASON_REQUIRED',
        'Give the reason and how the handover was verified.',
      );
    }
    const id = await this.prisma.$transaction(async (tx) => {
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
          version: number;
          courierId: string | null;
          assignmentId: string | null;
          marketId: string;
          storeId: string;
          leg: 'STORE' | 'PLATFORM';
          expectedCashMinor: bigint;
          currency: string;
        }[]
      >`
        SELECT status, version, courier_id AS "courierId", assignment_id AS "assignmentId",
               market_id AS "marketId", store_id AS "storeId", leg,
               expected_cash_minor AS "expectedCashMinor", currency
          FROM deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
      const d = rows[0]!;
      if (!CUSTODY_STATUSES.includes(d.status) || !d.courierId || !d.assignmentId) {
        throw new DomainError(
          'CONFLICT',
          'DELIVERY_NOT_IN_CUSTODY',
          'Only a picked-up delivery that is still on its way can be moved to another courier.',
          [{ field: 'status', issue: d.status }],
        );
      }
      if (d.assignmentId !== input.expectedAssignmentId) {
        throw new DomainError(
          'CONFLICT',
          'ASSIGNMENT_NOT_CURRENT',
          'Another courier holds this delivery now. Check it again.',
        );
      }
      if (d.courierId === input.courierId) {
        throw new DomainError(
          'CONFLICT',
          'SAME_COURIER',
          'This courier already holds the delivery.',
        );
      }
      const courier = await this.dispatch.lockCourier(tx, input.courierId);
      await this.dispatch.assertEligible(tx, courier, {
        courierId: input.courierId,
        deliveryId,
        marketId: d.marketId,
        storeId: d.storeId,
        leg: d.leg,
        expectedCashMinor: d.expectedCashMinor,
        byOffer: false,
      });
      // One delivery at a time: an offer the new courier had open elsewhere is withdrawn.
      await tx.$executeRaw`
        UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
         WHERE status = 'PENDING' AND courier_id = ${input.courierId}::uuid`;
      // Custody stays on the leg; a merchant courier gets no platform pay.
      const payout = d.leg === 'STORE' ? null : await this.dispatch.payoutNow(tx, deliveryId);

      const terms =
        d.leg === 'STORE'
          ? {}
          : await this.dispatch.additionTermsNow(tx, deliveryId, input.courierId);

      await tx.deliveryAssignment.update({
        where: { id: d.assignmentId },
        data: { status: 'TRANSFERRED', endedAt: new Date(), endReason: 'CUSTODY_TRANSFERRED' },
      });
      const assignment = await tx.deliveryAssignment.create({
        data: {
          ...terms,
          deliveryId,
          courierId: input.courierId,
          leg: d.leg,
          payoutMinor: payout?.amountMinor ?? null,
          payoutRuleId: payout?.ruleId ?? null,
          payoutRuleVersion: payout?.ruleVersion ?? null,
        },
      });
      const version = d.version + 1;
      await tx.$executeRaw`
        UPDATE deliveries SET courier_id = ${input.courierId}::uuid,
               assignment_id = ${assignment.id}::uuid, version = ${version}, updated_at = now()
         WHERE id = ${deliveryId}::uuid`;
      // D-025: the code belongs to the assignment; the customer gets a new one.
      await this.pins.openForAssignment(tx, { deliveryId, assignmentId: assignment.id });
      const payment = await this.payments.forOrder(ref.orderId, tx);
      const transfer = await tx.deliveryCustodyTransfer.create({
        data: {
          deliveryId,
          fromAssignmentId: d.assignmentId,
          toAssignmentId: assignment.id,
          fromCourierId: d.courierId,
          toCourierId: input.courierId,
          deliveryStatus: d.status,
          paymentStatus: payment?.status ?? null,
          expectedCashMinor: d.expectedCashMinor,
          currency: d.currency,
          reason,
          evidence,
          recordedBy: actor.userId,
        },
      });
      await tx.deliveryStatusHistory.create({
        data: {
          deliveryId,
          fromStatus: d.status,
          toStatus: d.status,
          actorType: 'ADMIN',
          actorId: actor.userId,
          reasonCode: 'CUSTODY_TRANSFERRED',
        },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'delivery.custody_transferred',
          resourceType: 'delivery',
          resourceId: deliveryId,
          requestId: actor.requestId,
          metadata: {
            transferId: transfer.id,
            fromCourierId: d.courierId,
            toCourierId: input.courierId,
            deliveryStatus: d.status,
            reason,
          },
        },
        tx,
      );
      await this.outbox.append(tx, {
        eventType: 'delivery.custody_transferred',
        aggregateType: 'delivery',
        aggregateId: deliveryId,
        aggregateVersion: BigInt(version),
        payload: {
          deliveryId,
          orderId: ref.orderId,
          to: d.status,
          courierId: input.courierId,
          fromCourierId: d.courierId,
          manual: true,
        },
      });
      return transfer.id;
    });
    return (await this.list(deliveryId)).find((t) => t.id === id)!;
  }

  async list(deliveryId: string): Promise<CustodyTransferView[]> {
    const rows = await this.prisma.deliveryCustodyTransfer.findMany({
      where: { deliveryId },
      orderBy: { createdAt: 'asc' },
    });
    const names = new Map<string, string>();
    for (const courierId of new Set(rows.flatMap((r) => [r.fromCourierId, r.toCourierId]))) {
      names.set(courierId, (await this.accounts.contact(courierId))?.displayName ?? '');
    }
    return rows.map((r) => ({
      id: r.id,
      deliveryId: r.deliveryId,
      fromCourierId: r.fromCourierId,
      fromCourierName: names.get(r.fromCourierId) ?? '',
      toCourierId: r.toCourierId,
      toCourierName: names.get(r.toCourierId) ?? '',
      deliveryStatus: r.deliveryStatus,
      paymentStatus: r.paymentStatus,
      expectedCashMinor: r.expectedCashMinor.toString(),
      currency: r.currency,
      reason: r.reason,
      evidence: r.evidence,
      recordedBy: r.recordedBy,
      createdAt: r.createdAt,
    }));
  }
}
