import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

/** Who an order concerns: its customer and its store (for routing notifications). */
export interface OrderPartiesView {
  orderId: string;
  customerId: string;
  storeId: string;
}

/** What another module may link to an order: who it concerns and its market. */
export interface OrderReferenceView extends OrderPartiesView {
  marketId: string;
}

/** What decides whether an order can be reviewed. */
export interface OrderCompletionView extends OrderReferenceView {
  status: string;
  /** When the order ended (completed or otherwise); null while it is open. */
  closedAt: Date | null;
}

/** Read-only: realtime routing needs the customer of an order the event does not name. */
@Injectable()
export class OrderParties {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * [db] is the caller's transaction when it has one open: a handler holding a transaction must
   * not wait for a second pooled connection (the worker runs as many jobs as the pool has
   * connections).
   */
  async of(
    orderId: string,
    db: PrismaService | TransactionClient = this.prisma,
  ): Promise<OrderPartiesView | null> {
    const o = await db.order.findUnique({
      where: { id: orderId },
      select: { id: true, customerId: true, storeId: true },
    });
    return o ? { orderId: o.id, customerId: o.customerId, storeId: o.storeId } : null;
  }

  /** For a module that links its own record to an order (support tickets). */
  async reference(
    orderId: string,
    db: PrismaService | TransactionClient = this.prisma,
  ): Promise<OrderReferenceView | null> {
    const o = await db.order.findUnique({
      where: { id: orderId },
      select: { id: true, customerId: true, storeId: true, marketId: true },
    });
    return o
      ? { orderId: o.id, customerId: o.customerId, storeId: o.storeId, marketId: o.marketId }
      : null;
  }

  async completion(
    orderId: string,
    db: PrismaService | TransactionClient = this.prisma,
  ): Promise<OrderCompletionView | null> {
    const o = await db.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        customerId: true,
        storeId: true,
        marketId: true,
        status: true,
        closedAt: true,
      },
    });
    if (!o) return null;
    const { id, ...facts } = o;
    return { orderId: id, ...facts };
  }
}
