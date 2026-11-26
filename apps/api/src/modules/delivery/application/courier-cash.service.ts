import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { PaymentsService } from '../../payments/payments.public.js';
import { ACTIVE_STATUSES } from '../domain/delivery-state.js';
import { DeliveryService } from './delivery.service.js';

export interface CourierCashView {
  courierId: string;
  marketId: string;
  currency: string;
  /** Collected on delivery, ever (minor units). */
  collectedMinor: string;
  /** Handed in to the platform, ever. */
  handedInMinor: string;
  /** Cash in hand: collected − handed in. */
  heldMinor: string;
  /** Expected cash of deliveries in progress. */
  activeExpectedMinor: string;
  /** held + active expected: what the limit is compared with (plus the next delivery). */
  exposureMinor: string;
  /** Effective limit, or null: no limit configured, so no cash deliveries (D-012). */
  limitMinor: string | null;
  /** Where the limit comes from: the courier's own override or the market default. */
  limitSource: 'COURIER' | 'MARKET' | null;
  handovers: {
    id: string;
    amountMinor: string;
    note: string | null;
    receivedBy: string;
    createdAt: Date;
  }[];
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');

/**
 * A courier's cash custody for Operations and Finance (D-012): cash in hand, deliveries in
 * progress, the effective limit, and the handovers Finance recorded. A handover lowers the cash
 * in hand and is audited; ledger postings for custody are T-PAY-CASH-003 (accounting review).
 */
@Injectable()
export class CourierCashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly deliveries: DeliveryService,
    private readonly markets: MarketQueries,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
  ) {}

  async view(courierId: string): Promise<CourierCashView> {
    const marketId = await this.deliveries.courierMarket(courierId);
    if (!marketId) throw notFound();
    const market = await this.markets.get(marketId);
    const cash = await this.payments.cashSummary(this.prisma, courierId, marketId);
    const active = await this.prisma.delivery.aggregate({
      where: { courierId, status: { in: [...ACTIVE_STATUSES] } },
      _sum: { expectedCashMinor: true },
    });
    const activeExpected = active._sum.expectedCashMinor ?? 0n;
    const limit = await this.policies.resolve('courier.cash_limit', { marketId, courierId });
    const handovers = await this.prisma.courierCashHandover.findMany({
      where: { courierId, marketId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return {
      courierId,
      marketId,
      currency: market?.currencyCode ?? '',
      collectedMinor: cash.collectedMinor.toString(),
      handedInMinor: cash.handedInMinor.toString(),
      heldMinor: cash.heldMinor.toString(),
      activeExpectedMinor: activeExpected.toString(),
      exposureMinor: (cash.heldMinor + activeExpected).toString(),
      limitMinor: limit.value ? limit.value.limit.amountMinor : null,
      limitSource:
        limit.source?.scope === 'COURIER' || limit.source?.scope === 'MARKET'
          ? limit.source.scope
          : null,
      handovers: handovers.map((h) => ({
        id: h.id,
        amountMinor: h.amountMinor.toString(),
        note: h.note,
        receivedBy: h.receivedBy,
        createdAt: h.createdAt,
      })),
    };
  }

  async recordHandover(
    courierId: string,
    input: { amountMinor: string; note?: string },
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<CourierCashView> {
    if (!/^[1-9][0-9]{0,15}$/.test(input.amountMinor)) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'Enter a positive amount.', [
        { field: 'amountMinor', issue: 'whole minor units' },
      ]);
    }
    const marketId = await this.deliveries.courierMarket(courierId);
    if (!marketId) throw notFound();
    const market = await this.markets.get(marketId);
    if (!market) throw notFound();
    const note = input.note?.trim() || null;
    await this.prisma.$transaction(async (tx) => {
      const recorded = await this.payments.recordHandover(
        {
          courierId,
          marketId,
          currency: market.currencyCode,
          amountMinor: BigInt(input.amountMinor),
          note,
          receivedBy: actor.principal.userId,
        },
        tx,
      );
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'courier.cash_handed_in',
          resourceType: 'courier',
          resourceId: courierId,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            handoverId: recorded.id,
            marketId,
            currency: market.currencyCode,
            amountMinor: input.amountMinor,
            heldAfterMinor: recorded.heldMinor.toString(),
            note,
          },
        },
        tx,
      );
    });
    return this.view(courierId);
  }
}
