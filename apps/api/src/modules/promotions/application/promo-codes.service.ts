import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { pageOfRows, type Paged } from '../../../platform/http/paging.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MerchantQueries, StoreTypeQueries } from '../../merchants/merchants.public.js';
import {
  assertCodeApproval,
  assertCodeRaise,
  assertMove,
  overLimit,
  type PromotionMove,
  type TermsInput,
  termsOf,
} from '../domain/promotion-rules.js';
import {
  lockPromotion,
  promotionInclude,
  promotionNotFound,
  type PromotionRow,
  type PromotionView,
  promotionView,
} from './promotion-records.js';

export interface NewCodeInput extends TermsInput {
  marketId: string;
  code: string;
  name: string;
  nameAr?: string | null;
  storeIds?: string[] | null;
  storeTypes?: string[] | null;
  minItemsMinor?: string | null;
  firstOrderOnly?: boolean;
  budgetMinor: string;
  perCustomerLimit: number;
}

export interface CodeStore {
  storeId: string;
  storeName: string | null;
}

export interface CodeStoreUse {
  storeId: string;
  storeName: string | null;
  uses: number;
  reservedMinor: string;
  spentMinor: string;
}

interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

const TARGET = { activate: 'ACTIVE', pause: 'PAUSED', resume: 'ACTIVE', end: 'ENDED' } as const;

const badStores = (field: string, issue: string) =>
  new DomainError('INVALID_INPUT', 'PROMOTION_STORES_INVALID', 'Choose stores of this market.', [
    { field, issue },
  ]);

/**
 * Platform promo codes (ADR-0048): drafted, paused and ended with `promotions.manage`; activated,
 * resumed and raised with `promotions.approve` (step-up, reason, four eyes above the policy's
 * own-approval budget).
 */
@Injectable()
export class PromoCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly merchants: MerchantQueries,
    private readonly storeTypes: StoreTypeQueries,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
  ) {}

  async list(query: {
    marketId?: string;
    status?: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
    cursor?: string;
    limit: number;
  }): Promise<Paged<PromotionView>> {
    const rows = await this.prisma.promotion.findMany({
      where: {
        fundedBy: 'PLATFORM',
        ...(query.marketId ? { marketId: query.marketId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      include: promotionInclude,
    });
    return pageOfRows(rows, query.limit, promotionView);
  }

  /**
   * One code and who it was used at. A store with its own courier and cash could collect the
   * platform's discount with invented customers (ADR-0048); staff watch this figure.
   */
  async view(
    id: string,
  ): Promise<PromotionView & { stores: CodeStoreUse[]; ownCourierStores: CodeStore[] }> {
    const row = await this.prisma.promotion.findFirst({
      where: { id, fundedBy: 'PLATFORM' },
      include: promotionInclude,
    });
    if (!row) throw promotionNotFound();
    const uses = await this.prisma.$queryRaw<
      { storeId: string; uses: number; reserved: bigint; spent: bigint }[]
    >`
      SELECT store_id::text AS "storeId", count(*)::int AS uses,
             coalesce(sum(amount_minor) FILTER (WHERE status = 'RESERVED'), 0)::bigint AS reserved,
             coalesce(sum(amount_minor) FILTER (WHERE status = 'SPENT'), 0)::bigint AS spent
        FROM promotion_redemptions
       WHERE promotion_id = ${id}::uuid AND status <> 'RELEASED'
       GROUP BY store_id
       ORDER BY sum(amount_minor) DESC, store_id
       LIMIT 20`;
    const names = await this.merchants.storeNames(uses.map((u) => u.storeId));
    return {
      ...promotionView(row),
      ownCourierStores: await this.ownCourierStores(row.storeIds),
      stores: uses.map((u) => ({
        storeId: u.storeId,
        storeName: names.get(u.storeId) ?? null,
        uses: u.uses,
        reservedMinor: u.reserved.toString(),
        spentMinor: u.spent.toString(),
      })),
    };
  }

  /**
   * The chosen stores that may deliver with their own couriers now: the code never applies there
   * (D-074b). Not refused at drafting, because a store can change its delivery mode.
   */
  private async ownCourierStores(storeIds: readonly string[]): Promise<CodeStore[]> {
    const found: string[] = [];
    for (const storeId of storeIds) {
      const store = await this.merchants.storeContext(storeId);
      if (store && store.deliveryMode !== 'PLATFORM_ONLY') found.push(storeId);
    }
    const names = await this.merchants.storeNames(found);
    return found.map((storeId) => ({ storeId, storeName: names.get(storeId) ?? null }));
  }

  async create(actor: Actor, input: NewCodeInput): Promise<PromotionView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const market = await this.markets.get(input.marketId, tx);
        if (!market) {
          throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'This market does not exist.');
        }
        const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
        const terms = termsOf(input, clock!.now);
        const storeIds = [...new Set(input.storeIds ?? [])];
        const storeTypes = [...new Set(input.storeTypes ?? [])];
        if (storeIds.length && storeTypes.length) {
          throw badStores('storeTypes', 'choose stores or store types, not both');
        }
        for (const storeId of storeIds) {
          const store = await this.merchants.storeContext(storeId, tx);
          if (store?.marketId !== market.id) throw badStores('storeIds', 'unknown store');
        }
        for (const type of storeTypes) {
          if (!(await this.storeTypes.byCode(type, tx))) {
            throw badStores('storeTypes', 'unknown store type');
          }
        }
        const row = await tx.promotion.create({
          data: {
            marketId: market.id,
            currency: market.currencyCode,
            fundedBy: 'PLATFORM',
            code: input.code.trim().toUpperCase(),
            name: input.name.trim(),
            nameAr: input.nameAr?.trim() || null,
            discountType: terms.type,
            rateBps: terms.rateBps,
            maxDiscountMinor: terms.maxDiscountMinor,
            amountMinor: terms.amountMinor,
            storeIds,
            storeTypes,
            minItemsMinor: input.minItemsMinor ? BigInt(input.minItemsMinor) : null,
            firstOrderOnly: input.firstOrderOnly ?? false,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            budgetMinor: BigInt(input.budgetMinor),
            perCustomerLimit: input.perCustomerLimit,
            createdBy: actor.principal.userId,
          },
          include: promotionInclude,
        });
        await this.record(tx, actor, 'created', row.id, { code: row.code });
        return promotionView(row);
      });
    } catch (error) {
      // The partial unique index decides, also between two drafts written at the same moment.
      if ((error as { code?: string }).code === 'P2002') {
        throw new DomainError(
          'CONFLICT',
          'PROMO_CODE_IN_USE',
          'This code is already used by an unfinished promotion.',
          [{ field: 'code', issue: 'in use' }],
        );
      }
      throw error;
    }
  }

  async move(
    actor: Actor,
    id: string,
    move: Exclude<PromotionMove, 'raise'>,
    input: { expectedVersion: number; reason: string },
  ): Promise<PromotionView> {
    return this.prisma.$transaction(async (tx) => {
      const row = await lockPromotion(tx, id, { fundedBy: 'PLATFORM' }, input.expectedVersion);
      assertMove(row.status, move);
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      const now = clock!.now;
      if (move === 'activate' || move === 'resume') {
        if (row.endsAt <= now) throw overLimit('endsAt', 'the period is over');
        await this.assertApproval(tx, row, row.budgetMinor!, actor);
      }
      const updated = await tx.promotion.update({
        where: { id: row.id },
        data: {
          status: TARGET[move],
          version: { increment: 1 },
          pausedBy: move === 'pause' ? actor.principal.userId : null,
          ...(move === 'activate' ? { activatedAt: now, activatedBy: actor.principal.userId } : {}),
          ...(move === 'end' ? { endedAt: now } : {}),
        },
        include: promotionInclude,
      });
      await this.record(tx, actor, move, row.id, { code: row.code, reason: input.reason });
      return promotionView(updated);
    });
  }

  async raiseBudget(
    actor: Actor,
    id: string,
    input: { expectedVersion: number; budgetMinor: string; reason: string },
  ): Promise<PromotionView> {
    return this.prisma.$transaction(async (tx) => {
      const row = await lockPromotion(tx, id, { fundedBy: 'PLATFORM' }, input.expectedVersion);
      assertMove(row.status, 'raise');
      const budgetMinor = BigInt(input.budgetMinor);
      if (budgetMinor <= row.budgetMinor!) {
        throw new DomainError(
          'RULE_VIOLATION',
          'PROMOTION_BUDGET_NOT_RAISED',
          'A budget can only be raised.',
        );
      }
      assertCodeRaise(await this.limits(tx, row), { budgetMinor, currency: row.currency });
      await this.assertApproval(tx, row, budgetMinor, actor);
      const updated = await tx.promotion.update({
        where: { id: row.id },
        data: { budgetMinor, version: { increment: 1 } },
        include: promotionInclude,
      });
      await this.record(tx, actor, 'budget_raised', row.id, {
        code: row.code,
        from: row.budgetMinor!.toString(),
        to: input.budgetMinor,
        reason: input.reason,
      });
      return promotionView(updated);
    });
  }

  private async assertApproval(
    tx: TransactionClient,
    row: PromotionRow,
    budgetMinor: bigint,
    actor: Actor,
  ): Promise<void> {
    assertCodeApproval(await this.limits(tx, row), {
      budgetMinor,
      currency: row.currency,
      createdBy: row.createdBy,
      approvedBy: actor.principal.userId,
    });
  }

  private limits(tx: TransactionClient, row: PromotionRow) {
    return this.policies.get('promotions.limits', { marketId: row.marketId }, tx);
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
