import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { Paged } from '../../../platform/http/paging.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { AccountQueries } from '../../identity/identity.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  CashHandInService,
  CashReviewService,
  type HandInAnswerKind,
  type HandInRecord,
  PaymentsService,
} from '../../payments/payments.public.js';
import { coveredView, handInView, type HandInView } from './cash-hand-in-view.js';
import type { CourierKindValue } from './courier.service.js';
import { OrderParties } from '../../ordering/ordering.public.js';

/** The most open orders one answer lists (oldest first): what one hand-in can name. */
const OPEN_ORDERS_SHOWN = 200;

export interface MyCashView {
  /** MERCHANT: the cash of store deliveries belongs to the store and is not shown here. */
  kind: CourierKindValue;
  employerName: string | null;
  currency: string;
  currencyExponent: number;
  heldMinor: string;
  openOrderCount: number;
  openOrders: {
    orderId: string;
    orderNumber: string;
    deliveredAt: Date;
    collectedMinor: string;
    openMinor: string;
  }[];
  openShortages: {
    id: string;
    amountMinor: string;
    createdAt: Date;
    orders: ReturnType<typeof coveredView>[];
  }[];
  awaitingAnswer: HandInView[];
}

export interface ReceiptView extends HandInView {
  courierId: string;
  courierName: string;
  marketId: string;
  receivedBy: string;
  note: string | null;
  review: { reviewedByName: string; note: string; reviewedAt: Date } | null;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'HAND_IN_NOT_FOUND', 'This hand-in does not exist.');

/**
 * The courier's own cash and hand-ins, and what Finance reads and reviews about them
 * (T-SETTLEMENT-009; D-012). The records belong to payments; this adds names and currencies.
 */
@Injectable()
export class CashHandInsService {
  constructor(
    private readonly orderRefs: OrderParties,
    private readonly prisma: PrismaService,
    private readonly handIns: CashHandInService,
    private readonly payments: PaymentsService,
    private readonly review: CashReviewService,
    private readonly markets: MarketQueries,
    private readonly merchants: MerchantQueries,
    private readonly accounts: AccountQueries,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async mine(courierId: string): Promise<MyCashView> {
    const profile = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      select: { marketId: true, kind: true, employerMerchantId: true },
    });
    if (!profile) {
      throw new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.');
    }
    const { marketId, kind, employerMerchantId } = profile;
    const market = await this.markets.get(marketId);
    const employerName = employerMerchantId
      ? ((await this.merchants.merchantNames([employerMerchantId])).get(employerMerchantId) ?? '')
      : null;
    const cash = await this.payments.cashSummary(this.prisma, courierId, marketId);
    const open = await this.handIns.openOrders(courierId, marketId);
    const shortages = (await this.review.list({ marketId, courierId })).filter(
      (d) => d.kind === 'COURIER_REMITTANCE_SHORTAGE' && d.status !== 'RESOLVED',
    );
    const covered = await this.handIns.ordersOfShortages(shortages.map((s) => s.id));
    const numbers = await this.orderRefs.numbers([
      ...open.map((o) => o.orderId),
      ...[...covered.values()].flat().map((o) => o.orderId),
    ]);
    return {
      kind,
      employerName,
      currency: market?.currencyCode ?? '',
      currencyExponent: market?.currencyExponent ?? 0,
      heldMinor: cash.heldMinor.toString(),
      openOrderCount: open.length,
      openOrders: open.slice(0, OPEN_ORDERS_SHOWN).map((o) => ({
        orderId: o.orderId,
        orderNumber: numbers.get(o.orderId) ?? '',
        deliveredAt: o.collectedAt,
        collectedMinor: o.collectedMinor.toString(),
        openMinor: o.openMinor.toString(),
      })),
      openShortages: shortages.map((s) => ({
        id: s.id,
        // Still missing: what the courier already brought is off (D-173e).
        amountMinor: (-BigInt(s.differenceMinor) - BigInt(s.broughtMinor)).toString(),
        createdAt: s.createdAt,
        orders: (covered.get(s.id) ?? []).map((o) => coveredView(o, numbers)),
      })),
      awaitingAnswer: await this.views(await this.handIns.awaitingAnswer(courierId)),
    };
  }

  async myHandIns(courierId: string, limit: number, cursor?: string): Promise<Paged<HandInView>> {
    const page = await this.handIns.page(courierId, limit, cursor);
    return new Paged(await this.views(page.items), page.nextCursor);
  }

  /** The courier confirms or disputes, once. Replays of the same request answer the same. */
  async answer(
    courierId: string,
    id: string,
    input: { answer: HandInAnswerKind; claimedMinor?: string; note?: string },
    key: string,
    ctx: RequestContext,
  ): Promise<HandInView> {
    const result = await this.idempotency.execute<HandInView>(
      {
        scope: `user:${courierId}`,
        operation: `POST /api/v1/courier/cash/hand-ins/${id}/answer`,
        key,
        requestHash: hashRequest({
          answer: input.answer,
          claimedMinor: input.claimedMinor ?? null,
          note: input.note ?? null,
        }),
      },
      async (tx) => {
        const after = await this.handIns.answer(tx, {
          id,
          courierId,
          answer: input.answer,
          claimedMinor: input.claimedMinor === undefined ? null : BigInt(input.claimedMinor),
          note: input.note ?? null,
        });
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: courierId,
            action: 'courier.cash_hand_in_answered',
            resourceType: 'courier_cash_handover',
            resourceId: id,
            requestId: ctx.requestId ?? null,
            metadata: {
              answer: input.answer,
              amountMinor: after.amountMinor.toString(),
              claimedMinor: after.answer?.claimedMinor?.toString() ?? null,
            },
          },
          tx,
        );
        const [view] = await this.views([after]);
        // Stored for replay: plain JSON.
        return { status: 200, body: JSON.parse(JSON.stringify(view)) as HandInView };
      },
    );
    return result.body;
  }

  /** The printable receipt of one hand-in of a courier. */
  async receipt(courierId: string, id: string): Promise<ReceiptView> {
    const record = await this.handIns.get(id);
    if (record.courierId !== courierId) throw notFound();
    const [view] = await this.receipts([record]);
    return view!;
  }

  /**
   * Disputes and hand-ins unanswered longer than the remittance policy's hours (no separate limit
   * is approved).
   */
  async attention(
    marketId: string,
  ): Promise<{ unansweredAfterHours: number; rows: ReceiptView[] }> {
    const { dueAfterHours } = await this.policies.require('courier.cash_remittance', { marketId });
    const rows = await this.handIns.needingAttention(
      marketId,
      new Date(Date.now() - dueAfterHours * 3_600_000),
    );
    return { unansweredAfterHours: dueAfterHours, rows: await this.receipts(rows) };
  }

  /** A second person notes a disputed hand-in as reviewed (audited). Money does not move. */
  async markReviewed(
    id: string,
    note: string,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<ReceiptView> {
    const actorId = actor.principal.userId;
    const after = await this.prisma.$transaction(async (tx) => {
      const reviewed = await this.handIns.review(tx, { id, actorId, note });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId,
          action: 'courier.cash_dispute_reviewed',
          resourceType: 'courier_cash_handover',
          resourceId: id,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            courierId: reviewed.courierId,
            marketId: reviewed.marketId,
            receiptNumber: reviewed.receiptNumber,
            amountMinor: reviewed.amountMinor.toString(),
            claimedMinor: reviewed.answer?.claimedMinor?.toString() ?? null,
            note: note.trim(),
          },
        },
        tx,
      );
      return reviewed;
    });
    const [view] = await this.receipts([after]);
    return view!;
  }

  /** Courier-safe views: no Finance remark and no reviewer. */
  async views(records: HandInRecord[]): Promise<HandInView[]> {
    const exponents = await this.exponents(records);
    const names = await this.names(records.map((r) => r.receivedBy));
    const numbers = await this.orderRefs.numbers(
      records.flatMap((r) => r.orders.map((o) => o.orderId)),
    );
    return records.map((r) =>
      handInView(r, exponents.get(r.marketId) ?? 0, names.get(r.receivedBy) ?? '', numbers),
    );
  }

  private async receipts(records: HandInRecord[]): Promise<ReceiptView[]> {
    const views = await this.views(records);
    const names = await this.names(
      records.flatMap((r) => [r.courierId, ...(r.review ? [r.review.reviewedBy] : [])]),
    );
    return records.map((r, i) => ({
      ...views[i]!,
      courierId: r.courierId,
      courierName: names.get(r.courierId) ?? '',
      marketId: r.marketId,
      receivedBy: r.receivedBy,
      note: r.note,
      review: r.review
        ? {
            reviewedByName: names.get(r.review.reviewedBy) ?? '',
            note: r.review.note,
            reviewedAt: r.review.reviewedAt,
          }
        : null,
    }));
  }

  private async exponents(records: HandInRecord[]): Promise<Map<string, number>> {
    const ids = [...new Set(records.map((r) => r.marketId))];
    const pairs = await Promise.all(
      ids.map(async (id) => [id, (await this.markets.get(id))?.currencyExponent ?? 0] as const),
    );
    return new Map(pairs);
  }

  private async names(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    const pairs = await Promise.all(
      unique.map(async (id) => [id, (await this.accounts.contact(id))?.displayName ?? ''] as const),
    );
    return new Map(pairs);
  }
}
