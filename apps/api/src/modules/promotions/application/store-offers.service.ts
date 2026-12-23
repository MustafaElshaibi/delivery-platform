import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { pageOfRows, type Paged } from '../../../platform/http/paging.js';
import { CatalogQueries } from '../../catalog/catalog.public.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MembershipAccess, MerchantQueries } from '../../merchants/merchants.public.js';
import {
  assertMove,
  assertOfferWithinLimits,
  MAX_UNFINISHED_OFFERS_PER_STORE,
  overLimit,
  type PromotionMove,
  type TermsInput,
  termsOf,
} from '../domain/promotion-rules.js';
import {
  lockPromotion,
  promotionInclude,
  promotionNotFound,
  type PromotionView,
  promotionView,
} from './promotion-records.js';

export interface NewOfferInput extends TermsInput {
  name: string;
  nameAr?: string | null;
  productIds?: string[] | null;
  minItemsMinor?: string | null;
  firstOrderOnly?: boolean;
  budgetMinor?: string | null;
  perCustomerLimit?: number | null;
}

interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

const TARGET = { activate: 'ACTIVE', pause: 'PAUSED', resume: 'ACTIVE', end: 'ENDED' } as const;

/**
 * A store's own offers (ADR-0048): owners and managers, own stores only, within the market's
 * `promotions.limits`. The terms are fixed when written; to change them, end it and make a new one.
 */
@Injectable()
export class StoreOffersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MembershipAccess,
    private readonly merchants: MerchantQueries,
    private readonly markets: MarketQueries,
    private readonly catalog: CatalogQueries,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
  ) {}

  private member(actor: Actor, storeId: string, write: boolean, db: TransactionClient) {
    return this.access.forStore(actor.principal, storeId, 'offers.manage', { write }, db);
  }

  async list(
    actor: Actor,
    storeId: string,
    page: { cursor?: string; limit: number },
  ): Promise<Paged<PromotionView>> {
    await this.member(actor, storeId, false, this.prisma);
    const rows = await this.prisma.promotion.findMany({
      where: {
        storeId,
        fundedBy: 'MERCHANT',
        ...(page.cursor ? { id: { lt: page.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: page.limit + 1,
      include: promotionInclude,
    });
    return pageOfRows(rows, page.limit, promotionView);
  }

  async view(actor: Actor, storeId: string, offerId: string): Promise<PromotionView> {
    await this.member(actor, storeId, false, this.prisma);
    const row = await this.prisma.promotion.findFirst({
      where: { id: offerId, storeId, fundedBy: 'MERCHANT' },
      include: promotionInclude,
    });
    if (!row) throw promotionNotFound();
    return promotionView(row);
  }

  async create(actor: Actor, storeId: string, input: NewOfferInput): Promise<PromotionView> {
    return this.prisma.$transaction(async (tx) => {
      await this.member(actor, storeId, true, tx);
      const store = await this.merchants.storeContext(storeId, tx);
      const market = store ? await this.markets.get(store.marketId, tx) : null;
      if (!store || !market) throw promotionNotFound();
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      const terms = termsOf(input, clock!.now);
      // One store's drafts are counted one at a time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`offers:${storeId}`}))`;
      const unfinished = await tx.promotion.count({
        where: {
          storeId,
          fundedBy: 'MERCHANT',
          status: { not: 'ENDED' },
          endsAt: { gt: clock!.now },
        },
      });
      if (unfinished >= MAX_UNFINISHED_OFFERS_PER_STORE) {
        throw new DomainError(
          'RULE_VIOLATION',
          'PROMOTION_STORE_LIMIT',
          `A branch holds at most ${MAX_UNFINISHED_OFFERS_PER_STORE} unfinished offers. End one first.`,
        );
      }
      assertOfferWithinLimits(
        await this.policies.get('promotions.limits', { marketId: market.id }, tx),
        { terms, startsAt: input.startsAt, endsAt: input.endsAt, currency: market.currencyCode },
      );
      const productIds = [...new Set(input.productIds ?? [])];
      if (productIds.length && !(await this.catalog.allBelongTo(tx, storeId, productIds))) {
        throw new DomainError(
          'INVALID_INPUT',
          'PROMOTION_PRODUCTS_INVALID',
          'Choose products of this store.',
          [{ field: 'productIds', issue: 'unknown product' }],
        );
      }
      const row = await tx.promotion.create({
        data: {
          marketId: market.id,
          currency: market.currencyCode,
          fundedBy: 'MERCHANT',
          merchantId: store.merchantId,
          storeId,
          name: input.name.trim(),
          nameAr: input.nameAr?.trim() || null,
          discountType: terms.type,
          rateBps: terms.rateBps,
          maxDiscountMinor: terms.maxDiscountMinor,
          amountMinor: terms.amountMinor,
          productScope: productIds.length ? 'CHOSEN' : 'ALL',
          minItemsMinor: input.minItemsMinor ? BigInt(input.minItemsMinor) : null,
          firstOrderOnly: input.firstOrderOnly ?? false,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          budgetMinor: input.budgetMinor ? BigInt(input.budgetMinor) : null,
          perCustomerLimit: input.perCustomerLimit ?? null,
          createdBy: actor.principal.userId,
          products: { create: productIds.map((productId) => ({ productId })) },
        },
        include: promotionInclude,
      });
      await this.record(tx, actor, 'created', row.id, { storeId });
      return promotionView(row);
    });
  }

  async move(
    actor: Actor,
    storeId: string,
    offerId: string,
    move: Exclude<PromotionMove, 'raise'>,
    expectedVersion: number,
  ): Promise<PromotionView> {
    return this.prisma.$transaction(async (tx) => {
      await this.member(actor, storeId, true, tx);
      const row = await lockPromotion(
        tx,
        offerId,
        { fundedBy: 'MERCHANT', storeId },
        expectedVersion,
      );
      assertMove(row.status, move);
      if (move === 'resume' && row.pausedByStaff) {
        throw new DomainError(
          'CONFLICT',
          'PROMOTION_PAUSED_BY_STAFF',
          'The platform paused this offer. Only its staff can lift that.',
        );
      }
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      const now = clock!.now;
      if (move === 'activate' || move === 'resume') {
        // The limits may have changed since it was drafted or paused; an ended period stays ended.
        if (row.endsAt <= now) throw overLimit('endsAt', 'the period is over');
        assertOfferWithinLimits(
          await this.policies.get('promotions.limits', { marketId: row.marketId }, tx),
          {
            terms: {
              type: row.discountType,
              rateBps: row.rateBps,
              maxDiscountMinor: row.maxDiscountMinor,
              amountMinor: row.amountMinor,
            },
            startsAt: row.startsAt,
            endsAt: row.endsAt,
            currency: row.currency,
          },
        );
      }
      const updated = await tx.promotion.update({
        where: { id: row.id },
        data: {
          status: TARGET[move],
          version: { increment: 1 },
          pausedBy: move === 'pause' ? actor.principal.userId : null,
          pausedByStaff: false,
          ...(move === 'activate' ? { activatedAt: now, activatedBy: actor.principal.userId } : {}),
          ...(move === 'end' ? { endedAt: now } : {}),
        },
        include: promotionInclude,
      });
      await this.record(tx, actor, move, row.id, { storeId });
      return promotionView(updated);
    });
  }

  async raiseBudget(
    actor: Actor,
    storeId: string,
    offerId: string,
    input: { expectedVersion: number; budgetMinor: string },
  ): Promise<PromotionView> {
    return this.prisma.$transaction(async (tx) => {
      await this.member(actor, storeId, true, tx);
      const row = await lockPromotion(
        tx,
        offerId,
        { fundedBy: 'MERCHANT', storeId },
        input.expectedVersion,
      );
      assertMove(row.status, 'raise');
      const budgetMinor = BigInt(input.budgetMinor);
      if (row.budgetMinor === null || budgetMinor <= row.budgetMinor) {
        throw new DomainError(
          'RULE_VIOLATION',
          'PROMOTION_BUDGET_NOT_RAISED',
          'A budget can only be raised.',
        );
      }
      const updated = await tx.promotion.update({
        where: { id: row.id },
        data: { budgetMinor, version: { increment: 1 } },
        include: promotionInclude,
      });
      await this.record(tx, actor, 'budget_raised', row.id, {
        storeId,
        from: row.budgetMinor.toString(),
        to: input.budgetMinor,
      });
      return promotionView(updated);
    });
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    id: string,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `promotion.${action}`,
        resourceType: 'promotion',
        resourceId: id,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}
