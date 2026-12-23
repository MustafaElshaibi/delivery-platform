import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/** What both management services share: the view, the locked read and the version check. */

export type PromotionRow = NonNullable<
  Awaited<ReturnType<TransactionClient['promotion']['findUnique']>>
> & { products: { productId: string }[] };

export const promotionInclude = {
  products: { select: { productId: true }, orderBy: { productId: 'asc' as const } },
};

export interface PromotionView {
  id: string;
  marketId: string;
  storeId: string | null;
  currency: string;
  fundedBy: 'MERCHANT' | 'PLATFORM';
  code: string | null;
  name: string;
  nameAr: string | null;
  discountType: 'PERCENTAGE' | 'FIXED';
  rateBps: number | null;
  maxDiscountMinor: string | null;
  amountMinor: string | null;
  productIds: string[] | null;
  storeIds: string[];
  storeTypes: string[];
  minItemsMinor: string | null;
  firstOrderOnly: boolean;
  startsAt: Date;
  endsAt: Date;
  budgetMinor: string | null;
  reservedMinor: string;
  spentMinor: string;
  perCustomerLimit: number | null;
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
  /** A store offer the platform paused: the merchant cannot resume it. */
  pausedByStaff: boolean;
  version: number;
  createdAt: Date;
}

const text = (value: bigint | null) => value?.toString() ?? null;

export function promotionView(row: PromotionRow): PromotionView {
  return {
    id: row.id,
    marketId: row.marketId,
    storeId: row.storeId,
    currency: row.currency,
    fundedBy: row.fundedBy,
    code: row.code,
    name: row.name,
    nameAr: row.nameAr,
    discountType: row.discountType,
    rateBps: row.rateBps,
    maxDiscountMinor: text(row.maxDiscountMinor),
    amountMinor: text(row.amountMinor),
    productIds: row.productScope === 'ALL' ? null : row.products.map((p) => p.productId),
    storeIds: row.storeIds,
    storeTypes: row.storeTypes,
    minItemsMinor: text(row.minItemsMinor),
    firstOrderOnly: row.firstOrderOnly,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    budgetMinor: text(row.budgetMinor),
    reservedMinor: row.reservedMinor.toString(),
    spentMinor: row.spentMinor.toString(),
    perCustomerLimit: row.perCustomerLimit,
    status: row.status,
    pausedByStaff: row.pausedByStaff,
    version: row.version,
    createdAt: row.createdAt,
  };
}

export const promotionNotFound = () =>
  new DomainError('NOT_FOUND', 'PROMOTION_NOT_FOUND', 'This offer does not exist.');

/** Locks the row (without blocking orders that reference it) and checks the caller's version. */
export async function lockPromotion(
  tx: TransactionClient,
  id: string,
  where: { fundedBy: 'MERCHANT' | 'PLATFORM'; storeId?: string },
  expectedVersion: number,
): Promise<PromotionRow> {
  await tx.$queryRaw`SELECT id FROM promotions WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  const row = await tx.promotion.findFirst({
    where: { id, ...where },
    include: promotionInclude,
  });
  if (!row) throw promotionNotFound();
  if (row.version !== expectedVersion) {
    throw new DomainError('CONFLICT', 'VERSION_CONFLICT', 'It changed. Reload and try again.');
  }
  return row;
}
