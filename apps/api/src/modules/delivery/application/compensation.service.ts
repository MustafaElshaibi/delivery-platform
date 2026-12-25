import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { AccrualPostingService } from './accrual-posting.service.js';
import { merchantCourierNotPaid } from './courier-additions.service.js';
import { assertCompensable, type CompensationBeneficiaryValue } from '../domain/compensation.js';
import { OrderParties } from '../../ordering/ordering.public.js';

export type CompensationStatusValue = 'PROPOSED' | 'APPROVED' | 'REJECTED';

export interface CompensationView {
  id: string;
  incidentId: string;
  beneficiary: CompensationBeneficiaryValue;
  beneficiaryId: string;
  marketId: string;
  currency: string;
  amountMinor: string;
  reason: string;
  status: CompensationStatusValue;
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  orderId: string;
  orderNumber: string;
  storeName: string;
  currencyExponent: number;
}

/** A reviewed incident that compensation can be proposed for. */
export interface CompensationCandidate {
  incidentId: string;
  orderId: string;
  orderNumber: string;
  storeName: string;
  cause: string;
  responsibleParty: string;
  resolvedAt: Date;
  hasCourier: boolean;
  currency: string;
  currencyExponent: number;
}

type Row = Omit<
  CompensationView,
  'amountMinor' | 'orderId' | 'orderNumber' | 'storeName' | 'currencyExponent'
> & {
  amountMinor: bigint;
};
const WITH_DELIVERY = {
  incident: {
    select: { delivery: { select: { orderId: true, storeId: true, marketId: true } } },
  },
} as const;
type Actor = { principal: Principal; ctx: RequestContext };

/**
 * Compensation proposals (T-DELIVERY-014): one person proposes an amount for a resolved incident,
 * a different one approves or rejects. Approval posts the accrual (N8, D-040) in the same
 * transaction; a rejection posts nothing. Nothing is paid here: payment is a settlement payout.
 */
@Injectable()
export class CompensationService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly merchants: MerchantQueries,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
    private readonly accruals: AccrualPostingService,
  ) {}

  async list(status?: CompensationStatusValue): Promise<CompensationView[]> {
    const rows = await this.prisma.compensationProposal.findMany({
      where: status ? { status } : {},
      orderBy: { proposedAt: 'desc' },
      take: 200,
      include: WITH_DELIVERY,
    });
    return this.views(this.prisma, rows);
  }

  /** Resolved incidents with a determined responsible party (newest first, 200). */
  async candidates(): Promise<CompensationCandidate[]> {
    const rows = await this.prisma.deliveryIncident.findMany({
      where: { status: 'RESOLVED', responsibleParty: { not: 'UNDETERMINED' } },
      orderBy: { resolvedAt: 'desc' },
      take: 200,
      include: {
        delivery: {
          select: { orderId: true, storeId: true, marketId: true, courierId: true, leg: true },
        },
      },
    });
    const names = await this.merchants.storeNames(rows.map((r) => r.delivery.storeId));
    const markets = await this.marketsOf(
      this.prisma,
      rows.map((r) => r.delivery.marketId),
    );
    const numbers = await this.orderRefs.numbers(rows.map((r) => r.delivery.orderId));
    return rows.map((r) => ({
      incidentId: r.id,
      orderId: r.delivery.orderId,
      orderNumber: numbers.get(r.delivery.orderId) ?? '',
      storeName: names.get(r.delivery.storeId) ?? '',
      cause: r.cause,
      responsibleParty: r.responsibleParty!,
      resolvedAt: r.resolvedAt!,
      // A merchant courier is never compensated by the platform (D-014).
      hasCourier: r.delivery.courierId !== null && r.delivery.leg === 'PLATFORM',
      currency: markets.get(r.delivery.marketId)?.currencyCode ?? '',
      currencyExponent: markets.get(r.delivery.marketId)?.currencyExponent ?? 0,
    }));
  }

  async propose(
    incidentId: string,
    input: { beneficiary: CompensationBeneficiaryValue; amountMinor: string; reason: string },
    actor: Actor,
  ): Promise<CompensationView> {
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Explain the compensation.');
    }
    const amountMinor = BigInt(input.amountMinor);
    if (amountMinor <= 0n || amountMinor > 10n ** 15n) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The amount is not valid.');
    }
    return this.prisma.$transaction(async (tx) => {
      // Serialises proposals of one incident; a resolution is final, so its facts cannot change.
      await tx.$queryRaw`
        SELECT id FROM delivery_incidents WHERE id = ${incidentId}::uuid FOR UPDATE`;
      const incident = await tx.deliveryIncident.findUnique({
        where: { id: incidentId },
        include: { delivery: true },
      });
      if (!incident) {
        throw new DomainError('NOT_FOUND', 'INCIDENT_NOT_FOUND', 'This incident does not exist.');
      }
      assertCompensable(incident, input.beneficiary);
      if (input.beneficiary === 'COURIER' && incident.delivery.leg === 'STORE') {
        throw merchantCourierNotPaid();
      }
      const { courierId, storeId, marketId } = incident.delivery;
      const beneficiaryId =
        input.beneficiary === 'COURIER'
          ? courierId
          : (await this.merchants.storeContext(storeId, tx))?.merchantId;
      if (!beneficiaryId) {
        throw new DomainError('RULE_VIOLATION', 'NO_COURIER', 'This delivery has no courier.');
      }
      const market = await this.markets.get(marketId);
      if (!market) throw new Error('delivery market is missing');
      const live = await tx.compensationProposal.count({
        where: { incidentId, beneficiary: input.beneficiary, status: { not: 'REJECTED' } },
      });
      if (live > 0) {
        throw new DomainError(
          'CONFLICT',
          'COMPENSATION_EXISTS',
          'This beneficiary already has a pending or approved compensation.',
        );
      }
      const row = await tx.compensationProposal.create({
        data: {
          incidentId,
          beneficiary: input.beneficiary,
          beneficiaryId,
          marketId,
          currency: market.currencyCode,
          amountMinor,
          reason,
          proposedBy: actor.principal.userId,
        },
        include: WITH_DELIVERY,
      });
      await this.record(tx, 'proposed', row, actor);
      return (await this.views(tx, [row]))[0]!;
    });
  }

  async decide(
    id: string,
    status: 'APPROVED' | 'REJECTED',
    note: string | undefined,
    actor: Actor,
  ): Promise<CompensationView> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.compensationProposal.findUnique({ where: { id } });
      if (!before) {
        throw new DomainError(
          'NOT_FOUND',
          'COMPENSATION_NOT_FOUND',
          'This proposal does not exist.',
        );
      }
      if (before.proposedBy === actor.principal.userId) {
        throw new DomainError(
          'FORBIDDEN',
          'FOUR_EYES_REQUIRED',
          'A different person must decide your proposal.',
        );
      }
      const changed = await tx.compensationProposal.updateMany({
        where: { id, status: 'PROPOSED' },
        data: {
          status,
          decidedBy: actor.principal.userId,
          decidedAt: new Date(),
          decisionNote: note?.trim() || null,
        },
      });
      if (changed.count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'COMPENSATION_ALREADY_DECIDED',
          'This proposal is already decided.',
        );
      }
      const row = await tx.compensationProposal.findUniqueOrThrow({
        where: { id },
        include: WITH_DELIVERY,
      });
      if (status === 'APPROVED') await this.accruals.postCompensation(tx, row);
      await this.record(tx, status === 'APPROVED' ? 'approved' : 'rejected', row, actor);
      return (await this.views(tx, [row]))[0]!;
    });
  }

  private async marketsOf(db: TransactionClient, ids: string[]) {
    const found = new Map<string, { currencyCode: string; currencyExponent: number }>();
    for (const id of new Set(ids)) {
      const market = await this.markets.get(id, db);
      if (market) found.set(id, market);
    }
    return found;
  }

  private async views(
    db: TransactionClient,
    rows: (Row & {
      incident: { delivery: { orderId: string; storeId: string; marketId: string } };
    })[],
  ): Promise<CompensationView[]> {
    const names = await this.merchants.storeNames(
      rows.map((r) => r.incident.delivery.storeId),
      db,
    );
    const markets = await this.marketsOf(
      db,
      rows.map((r) => r.marketId),
    );
    const numbers = await this.orderRefs.numbers(
      rows.map((r) => r.incident.delivery.orderId),
      db,
    );
    return rows.map(({ incident, amountMinor, ...row }) => ({
      ...row,
      amountMinor: amountMinor.toString(),
      orderId: incident.delivery.orderId,
      orderNumber: numbers.get(incident.delivery.orderId) ?? '',
      storeName: names.get(incident.delivery.storeId) ?? '',
      currencyExponent: markets.get(row.marketId)?.currencyExponent ?? 0,
    }));
  }

  private async record(
    tx: TransactionClient,
    step: 'proposed' | 'approved' | 'rejected',
    row: Row,
    actor: Actor,
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `delivery.compensation_${step}`,
        resourceType: 'compensation_proposal',
        resourceId: row.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: {
          incidentId: row.incidentId,
          beneficiary: row.beneficiary,
          beneficiaryId: row.beneficiaryId,
          amountMinor: row.amountMinor.toString(),
          currency: row.currency,
          reason: row.reason,
          decisionNote: row.decisionNote,
        },
      },
      tx,
    );
    await this.outbox.append(tx, {
      eventType: `delivery.compensation_${step}`,
      aggregateType: 'compensation_proposal',
      aggregateId: row.id,
      payload: { proposalId: row.id, incidentId: row.incidentId },
    });
  }
}
