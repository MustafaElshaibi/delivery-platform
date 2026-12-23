import { Injectable } from '@nestjs/common';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { pageOfRows, type Paged } from '../../../platform/http/paging.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { assertMove } from '../domain/promotion-rules.js';
import {
  lockPromotion,
  promotionInclude,
  type PromotionView,
  promotionView,
} from './promotion-records.js';
import { DomainError } from '../../../common/errors/domain-error.js';

export type StaffOfferAction = 'pause' | 'end' | 'release';

/**
 * Staff stop a store's offer (ADR-0048): pause, end, or lift their own pause. They never start,
 * resume or raise one: that is the store's money.
 */
@Injectable()
export class StaffStoreOffersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly merchants: MerchantQueries,
  ) {}

  async list(query: {
    marketId?: string;
    storeId?: string;
    status?: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
    cursor?: string;
    limit: number;
  }): Promise<Paged<PromotionView & { storeName: string | null }>> {
    const rows = await this.prisma.promotion.findMany({
      where: {
        fundedBy: 'MERCHANT',
        ...(query.marketId ? { marketId: query.marketId } : {}),
        ...(query.storeId ? { storeId: query.storeId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      include: promotionInclude,
    });
    const names = await this.merchants.storeNames(rows.map((r) => r.storeId!));
    return pageOfRows(rows, query.limit, (r) => ({
      ...promotionView(r),
      storeName: names.get(r.storeId!) ?? null,
    }));
  }

  async act(
    actor: { principal: Principal; ctx: RequestContext },
    id: string,
    action: StaffOfferAction,
    input: { expectedVersion: number; reason: string },
  ): Promise<PromotionView> {
    return this.prisma.$transaction(async (tx) => {
      const row = await lockPromotion(tx, id, { fundedBy: 'MERCHANT' }, input.expectedVersion);
      // A pause also takes over the store's own, so that the store cannot resume it.
      const allowed = {
        pause: row.status === 'ACTIVE' || (row.status === 'PAUSED' && !row.pausedByStaff),
        release: row.pausedByStaff,
        end: true,
      }[action];
      if (action === 'end') assertMove(row.status, 'end');
      if (!allowed) {
        throw new DomainError(
          'CONFLICT',
          'PROMOTION_STATE_CONFLICT',
          'This cannot be done in the current state.',
          [{ field: 'status', issue: row.status }],
        );
      }
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      const updated = await tx.promotion.update({
        where: { id: row.id },
        data: {
          version: { increment: 1 },
          pausedByStaff: action === 'pause',
          pausedBy: action === 'pause' ? actor.principal.userId : null,
          ...(action === 'pause' ? { status: 'PAUSED' as const } : {}),
          // Lifting the pause leaves it paused: the store resumes it when it chooses.
          ...(action === 'end' ? { status: 'ENDED' as const, endedAt: clock!.now } : {}),
        },
        include: promotionInclude,
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: `promotion.staff_${action}`,
          resourceType: 'promotion',
          resourceId: row.id,
          requestId: actor.ctx.requestId ?? null,
          metadata: { storeId: row.storeId, reason: input.reason },
        },
        tx,
      );
      return promotionView(updated);
    });
  }
}
