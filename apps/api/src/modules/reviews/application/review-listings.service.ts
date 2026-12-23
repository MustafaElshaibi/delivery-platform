import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { AccountDirectory } from '../../identity/identity.public.js';
import {
  MembershipAccess,
  type MemberPrincipal,
  MerchantQueries,
  PublicStores,
  storeNotVisible,
} from '../../merchants/merchants.public.js';
import type { RatingSummary } from '../domain/review-rules.js';
import { StoreRatings } from './store-ratings.js';

/** How many public comments a branch page shows. */
export const PUBLIC_COMMENTS = 20;

export interface PublicReviews {
  rating: RatingSummary | null;
  /** Empty unless the market's policy allows public comments. Never who wrote them. */
  comments: { comment: string; date: string }[];
}

/** What a member of the branch reads: no customer, no courier rating. */
export interface MerchantReview {
  id: string;
  orderId: string;
  storeRating: number;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  edited: boolean;
}

export interface AdminReview {
  id: string;
  orderId: string;
  marketId: string;
  storeId: string;
  storeName: string;
  storeRating: number;
  courierRating: number | null;
  courierId: string | null;
  courierName: string | null;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  edited: boolean;
  hiddenAt: Date | null;
  hiddenByName: string | null;
  hiddenReason: string | null;
}

export interface AdminReviewFilters {
  storeId?: string | undefined;
  marketId?: string | undefined;
  rating?: number | undefined;
  hidden?: boolean | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

interface AdminRow {
  id: string;
  orderId: string;
  marketId: string;
  storeId: string;
  storeRating: number;
  courierRating: number | null;
  courierId: string | null;
  comment: string | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
  hiddenAt: Date | null;
  hiddenBy: string | null;
  hiddenReason: string | null;
}

function page<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}

/** Review lists for the public, the branch's members and staff (T-REVIEW-001). */
@Injectable()
export class ReviewListings {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly ratings: StoreRatings,
    private readonly stores: PublicStores,
    private readonly merchants: MerchantQueries,
    private readonly access: MembershipAccess,
    private readonly accounts: AccountDirectory,
  ) {}

  /**
   * The public side of a branch: the rating and, only where the policy allows it and the branch
   * has enough reviews to show a rating, the newest comments with their date. No review ids,
   * times, stars or anything about who wrote them.
   */
  async publicReviews(storeId: string): Promise<PublicReviews> {
    if (!(await this.stores.isVisible(storeId))) throw storeNotVisible();
    const store = await this.merchants.storeContext(storeId);
    if (!store) throw storeNotVisible();
    const rating =
      (await this.ratings.publicRatings([storeId], store.marketId)).get(storeId) ?? null;
    const { publicComments } = await this.policies.require('reviews.rules', {
      marketId: store.marketId,
    });
    if (!rating || !publicComments) return { rating, comments: [] };
    const rows = await this.prisma.review.findMany({
      where: { storeId, hiddenAt: null, comment: { not: null } },
      orderBy: { id: 'desc' },
      take: PUBLIC_COMMENTS,
      select: { comment: true, createdAt: true },
    });
    return {
      rating,
      comments: rows.map((r) => ({
        comment: r.comment!,
        date: r.createdAt.toISOString().slice(0, 10),
      })),
    };
  }

  /** Branch scope and the `reviews.view` capability; hidden reviews are not listed. */
  async forMember(
    who: MemberPrincipal,
    storeId: string,
    options: { cursor?: string | undefined; limit?: number | undefined },
  ): Promise<Page<MerchantReview> & { rating: RatingSummary | null }> {
    await this.access.forStore(who, storeId, 'reviews.view', { write: false });
    const limit = options.limit ?? 20;
    const rows = await this.prisma.review.findMany({
      where: {
        storeId,
        hiddenAt: null,
        ...(options.cursor ? { id: { lt: options.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        orderId: true,
        storeRating: true,
        comment: true,
        revision: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    const result = page(rows, limit);
    return {
      items: result.items.map(({ revision, ...r }) => ({ ...r, edited: revision > 1 })),
      nextCursor: result.nextCursor,
      rating: await this.ratings.memberRating(storeId),
    };
  }

  /** Staff: newest first, with the courier rating and moderation state. */
  async forStaff(filters: AdminReviewFilters): Promise<Page<AdminReview>> {
    const limit = filters.limit ?? 50;
    const rows = await this.prisma.review.findMany({
      where: {
        ...(filters.storeId ? { storeId: filters.storeId } : {}),
        ...(filters.marketId ? { marketId: filters.marketId } : {}),
        ...(filters.rating ? { storeRating: filters.rating } : {}),
        ...(filters.hidden === undefined
          ? {}
          : { hiddenAt: filters.hidden ? { not: null } : null }),
        ...(filters.cursor ? { id: { lt: filters.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const result = page(rows, limit);
    return { items: await this.adminRows(result.items), nextCursor: result.nextCursor };
  }

  /** Names for a whole page in two queries. Display names only. */
  async adminRows(rows: AdminRow[]): Promise<AdminReview[]> {
    const storeNames = await this.merchants.storeNames(rows.map((r) => r.storeId));
    const people = await this.accounts.displayNames([
      ...new Set(rows.flatMap((r) => [r.courierId, r.hiddenBy]).filter((id) => id !== null)),
    ]);
    return rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      marketId: r.marketId,
      storeId: r.storeId,
      storeName: storeNames.get(r.storeId) ?? '',
      storeRating: r.storeRating,
      courierRating: r.courierRating,
      courierId: r.courierId,
      courierName: r.courierId ? (people.get(r.courierId) ?? null) : null,
      comment: r.comment,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      edited: r.revision > 1,
      hiddenAt: r.hiddenAt,
      hiddenByName: r.hiddenBy ? (people.get(r.hiddenBy) ?? null) : null,
      hiddenReason: r.hiddenReason,
    }));
  }
}
