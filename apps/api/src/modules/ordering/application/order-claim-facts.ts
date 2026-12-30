import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { orderNumberText } from '../domain/order-number.js';
import { revisionLines } from '../domain/order-revision.js';

export interface ClaimableOrderLine {
  orderItemId: string;
  name: string;
  nameAr: string | null;
  variantName: string | null;
  /** Effective quantity: the latest revision's, else the order's (0 = removed). */
  quantity: number;
  lineTotalMinor: bigint;
  discountShareMinor: bigint;
}

export interface ClaimOrderFacts {
  orderId: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  merchantId: string;
  marketId: string;
  currency: string;
  status: string;
  paymentMethod: string;
  storeName: string;
  storeNameAr: string | null;
  /** When the order ended; null while it is open. */
  closedAt: Date | null;
  commissionMinor: bigint;
  merchantDiscountMinor: bigint;
  deliveryFeeMinor: bigint;
  lines: ClaimableOrderLine[];
}

/** Read-only: what a claim about an order's items needs to know (T-PAYMENT-009). */
@Injectable()
export class OrderClaimFacts {
  constructor(private readonly prisma: PrismaService) {}

  async of(orderId: string, db: TransactionClient = this.prisma): Promise<ClaimOrderFacts | null> {
    return (await this.many([orderId], db)).get(orderId) ?? null;
  }

  async many(
    orderIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, ClaimOrderFacts>> {
    const orders = await db.order.findMany({
      where: { id: { in: [...orderIds] } },
      include: {
        items: { orderBy: { position: 'asc' } },
        revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
      },
    });
    return new Map(
      orders.map((o) => {
        const revision = o.revisions[0];
        const revised = new Map(
          revision ? revisionLines(revision.lines).map((l) => [l.orderItemId, l]) : [],
        );
        const money = revision ?? o;
        const facts: ClaimOrderFacts = {
          orderId: o.id,
          orderNumber: orderNumberText(o.orderNumber),
          customerId: o.customerId,
          storeId: o.storeId,
          merchantId: o.merchantId,
          marketId: o.marketId,
          currency: o.currency,
          status: o.status,
          paymentMethod: o.paymentMethod,
          storeName: o.sellerStoreName,
          storeNameAr: o.sellerStoreNameAr,
          closedAt: o.closedAt,
          commissionMinor: money.commissionMinor,
          merchantDiscountMinor: money.merchantDiscountMinor,
          deliveryFeeMinor: money.deliveryFeeMinor,
          lines: o.items.map((i) => {
            const line = revised.get(i.id);
            return {
              orderItemId: i.id,
              name: i.productName,
              nameAr: i.productNameAr,
              variantName: i.variantName,
              // A revision that no longer lists a line removed it.
              quantity: revision ? (line?.quantity ?? 0) : i.quantity,
              lineTotalMinor: line ? BigInt(line.lineTotalMinor) : i.lineTotalMinor,
              discountShareMinor: line ? BigInt(line.discountShareMinor) : i.discountShareMinor,
            };
          }),
        };
        return [o.id, facts] as const;
      }),
    );
  }
}
