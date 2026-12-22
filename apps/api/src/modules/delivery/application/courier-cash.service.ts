import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  CashReviewService,
  type DiscrepancyView,
  PaymentsService,
  type Resolution,
} from '../../payments/payments.public.js';
import { AccountQueries } from '../../identity/identity.public.js';
import {
  CashReconciliationService,
  type ReconciliationReport,
} from './cash-reconciliation.service.js';
import { CashExposureService } from './cash-exposure.service.js';
import type { CourierKindValue } from './courier.service.js';
import { DeliveryService } from './delivery.service.js';

export interface CourierCashView {
  courierId: string;
  marketId: string;
  /** PLATFORM or MERCHANT (D-014): a merchant courier's store cash is not the platform's. */
  kind: CourierKindValue;
  /** The merchant, for a merchant courier (also after the employment ended); else null. */
  employerName: string | null;
  currency: string;
  /** Collected on delivery, ever (minor units). */
  collectedMinor: string;
  /** Handed in to the platform, ever. */
  handedInMinor: string;
  /** Cash in hand: collected − handed in − declared short. */
  heldMinor: string;
  /** Declared short at a close and not resolved yet (still counts toward the limit). */
  openShortageMinor: string;
  /** courier_cash_in_hand in the books (lower for cash collected before the books existed). */
  booksMinor: string;
  /** Expected cash of deliveries in progress. */
  activeExpectedMinor: string;
  /** held + open shortages + active expected: compared with the limit (plus the next delivery). */
  exposureMinor: string;
  /** Effective limit, or null: no limit configured, so no cash deliveries (D-012). */
  limitMinor: string | null;
  /** The market default limit, or null when the market has none. */
  marketLimitMinor: string | null;
  /** The courier's own override, or null when they use the market default. */
  courierLimitMinor: string | null;
  /** Limit − exposure: what the courier can still take; negative when over; null without a limit. */
  remainingMinor: string | null;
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
    private readonly review: CashReviewService,
    private readonly reconciler: CashReconciliationService,
    private readonly accounts: AccountQueries,
    private readonly exposure: CashExposureService,
    private readonly merchants: MerchantQueries,
  ) {}

  async view(courierId: string): Promise<CourierCashView> {
    const profile = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      select: { marketId: true, kind: true, employerMerchantId: true },
    });
    if (!profile) throw notFound();
    const { marketId, kind, employerMerchantId } = profile;
    const employerName = employerMerchantId
      ? ((await this.merchants.merchantNames([employerMerchantId])).get(employerMerchantId) ?? '')
      : null;
    const market = await this.markets.get(marketId);
    const cash = await this.payments.cashSummary(this.prisma, courierId, marketId);
    const books = await this.review.booksFor(courierId, marketId, market?.currencyCode ?? '');
    // The same calculation assignment uses (D-012), so this page and the limit never disagree.
    const exposure = await this.exposure.of(courierId, marketId);
    const limit = await this.policies.resolve('courier.cash_limit', { marketId, courierId });
    const marketLimit = await this.policies.resolve('courier.cash_limit', { marketId });
    const courierOverride = limit.source?.scope === 'COURIER' ? limit.value : null;
    const handovers = await this.prisma.courierCashHandover.findMany({
      where: { courierId, marketId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return {
      courierId,
      marketId,
      kind,
      employerName,
      currency: market?.currencyCode ?? '',
      collectedMinor: cash.collectedMinor.toString(),
      handedInMinor: cash.handedInMinor.toString(),
      heldMinor: cash.heldMinor.toString(),
      openShortageMinor: cash.openShortageMinor.toString(),
      booksMinor: books.toString(),
      activeExpectedMinor: exposure.activeExpectedMinor.toString(),
      exposureMinor: exposure.exposureMinor.toString(),
      limitMinor: limit.value ? limit.value.limit.amountMinor : null,
      marketLimitMinor: marketLimit.value ? marketLimit.value.limit.amountMinor : null,
      courierLimitMinor: courierOverride ? courierOverride.limit.amountMinor : null,
      remainingMinor: limit.value
        ? (BigInt(limit.value.limit.amountMinor) - exposure.exposureMinor).toString()
        : null,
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

  /**
   * Finance closes a courier's cash: the counted amount is handed in; anything missing is a
   * remittance shortage with a reason, pending a four-eyes review (T-SETTLEMENT-003). Audited.
   */
  async close(
    courierId: string,
    input: { countedMinor: string; expectedHeldMinor: string; reason?: string },
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<CourierCashView> {
    if (!/^(0|[1-9][0-9]{0,15})$/.test(input.countedMinor)) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'Enter the amount counted.', [
        { field: 'countedMinor', issue: 'whole minor units' },
      ]);
    }
    const marketId = await this.deliveries.courierMarket(courierId);
    if (!marketId) throw notFound();
    const market = await this.markets.get(marketId);
    if (!market) throw notFound();
    await this.prisma.$transaction(async (tx) => {
      const closed = await this.review.closeRemittance(tx, {
        courierId,
        marketId,
        currency: market.currencyCode,
        countedMinor: BigInt(input.countedMinor),
        expectedHeldMinor: BigInt(input.expectedHeldMinor),
        reason: input.reason,
        actorId: actor.principal.userId,
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'courier.cash_closed',
          resourceType: 'courier',
          resourceId: courierId,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            marketId,
            currency: market.currencyCode,
            countedMinor: input.countedMinor,
            shortageMinor: closed.shortageMinor.toString(),
            handoverId: closed.handoverId,
            discrepancyId: closed.discrepancyId,
            reason: input.reason?.trim() || null,
          },
        },
        tx,
      );
    });
    return this.view(courierId);
  }

  async discrepancies(filter: {
    marketId: string;
    status?: 'OPEN' | 'PROPOSED' | 'RESOLVED';
    courierId?: string;
  }): Promise<(DiscrepancyView & { courierName: string })[]> {
    const rows = await this.review.list(filter);
    const names = await this.names(rows.map((r) => r.courierId));
    return rows.map((r) => ({ ...r, courierName: names.get(r.courierId) ?? '' }));
  }

  /** Propose, approve or reject a shortage resolution (four eyes by user id, D-017b). Audited. */
  async decide(
    id: string,
    step: 'propose' | 'approve' | 'reject',
    input: { resolution?: Resolution; reason?: string },
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<DiscrepancyView & { courierName: string }> {
    const actorId = actor.principal.userId;
    const result = await this.prisma.$transaction(async (tx) => {
      const before = await this.review.get(id, tx);
      const after =
        step === 'propose'
          ? await this.review.propose(tx, {
              id,
              resolution: input.resolution!,
              reason: input.reason,
              actorId,
            })
          : step === 'approve'
            ? await this.review.approve(tx, { id, actorId })
            : await this.review.reject(tx, { id, actorId });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId,
          action: `cash.discrepancy_${step === 'propose' ? 'proposed' : step === 'approve' ? 'approved' : 'rejected'}`,
          resourceType: 'cash_discrepancy',
          resourceId: id,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            kind: before.kind,
            courierId: before.courierId,
            marketId: before.marketId,
            differenceMinor: before.differenceMinor,
            resolution: step === 'propose' ? (input.resolution ?? null) : before.proposedResolution,
            reason: step === 'approve' ? before.proposalReason : (input.reason?.trim() ?? null),
            proposedBy: step === 'propose' ? actorId : before.proposedBy,
          },
        },
        tx,
      );
      return after;
    });
    const names = await this.names([result.courierId]);
    return { ...result, courierName: names.get(result.courierId) ?? '' };
  }

  async reconciliation(marketId: string): Promise<
    Omit<ReconciliationReport, 'rows'> & {
      rows: (ReconciliationReport['rows'][number] & { courierName: string })[];
    }
  > {
    const report = await this.reconciler.report(marketId);
    const names = await this.names(report.rows.map((r) => r.courierId));
    return {
      ...report,
      rows: report.rows.map((r) => ({ ...r, courierName: names.get(r.courierId) ?? '' })),
    };
  }

  async days(marketId: string, businessDate: string) {
    const rows = await this.review.days(marketId, businessDate);
    const names = await this.names(rows.map((r) => r.courierId));
    return rows.map((r) => ({
      courierId: r.courierId,
      courierName: names.get(r.courierId) ?? '',
      currency: r.currency,
      businessDate: r.businessDate.toISOString().slice(0, 10),
      timezone: r.timezone,
      heldMinor: r.heldMinor.toString(),
      booksMinor: r.booksMinor.toString(),
      openShortageMinor: r.openShortageMinor.toString(),
      oldestHeldAt: r.oldestHeldAt,
      dueAfterHours: r.dueAfterHours,
      overdue: r.overdue,
      createdAt: r.createdAt,
    }));
  }

  private async names(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    const pairs = await Promise.all(
      unique.map(async (id) => [id, (await this.accounts.contact(id))?.displayName ?? ''] as const),
    );
    return new Map(pairs);
  }
}
