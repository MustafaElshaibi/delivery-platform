import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { Paged } from '../../../platform/http/paging.js';
import { orderNumberText } from '../domain/order-number.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who an order concerns: its customer and its store (for routing notifications). */
export interface OrderPartiesView {
  orderId: string;
  customerId: string;
  storeId: string;
  /** An order for a later time (T-ORDER-011). */
  later?: boolean;
}

/** What another module may link to an order: who it concerns and its market. */
export interface OrderReferenceView extends OrderPartiesView {
  marketId: string;
  /** The reference people read out (ADR-0050). */
  orderNumber: string;
}

/** A record of another module, with its order's number beside the order's id. */
export type Numbered<T extends { orderId: string | null }> = T & {
  orderNumber: T['orderId'] extends string ? string : string | null;
};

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
      select: { id: true, customerId: true, storeId: true, windowStart: true },
    });
    return o
      ? {
          orderId: o.id,
          customerId: o.customerId,
          storeId: o.storeId,
          later: o.windowStart !== null,
        }
      : null;
  }

  /**
   * The store of an order that is still waiting for its answer (PLACED, deadline not passed, no
   * amendment waiting for the customer, D-120), else null. The order row is share-locked until
   * [tx] ends, so no answer can commit between this check and what the caller records.
   */
  async waitingForStore(orderId: string, tx: TransactionClient): Promise<string | null> {
    const locked = await tx.$queryRaw<{ storeId: string }[]>`
      SELECT store_id AS "storeId" FROM orders
       WHERE id = ${orderId}::uuid AND status = 'PLACED' FOR SHARE`;
    if (!locked[0]) return null;
    const open = await tx.$queryRaw<{ ok: number }[]>`
      SELECT 1 AS ok FROM orders o
       WHERE o.id = ${orderId}::uuid AND o.acceptance_deadline > clock_timestamp()
         AND NOT EXISTS (SELECT 1 FROM order_amendments a
                          WHERE a.order_id = o.id AND a.status = 'PENDING')`;
    return open[0] ? locked[0].storeId : null;
  }

  /** For a module that links its own record to an order (support tickets). */
  async reference(
    orderId: string,
    db: PrismaService | TransactionClient = this.prisma,
  ): Promise<OrderReferenceView | null> {
    const o = await db.order.findUnique({
      where: { id: orderId },
      select: { id: true, customerId: true, storeId: true, marketId: true, orderNumber: true },
    });
    return o
      ? {
          orderId: o.id,
          customerId: o.customerId,
          storeId: o.storeId,
          marketId: o.marketId,
          orderNumber: orderNumberText(o.orderNumber),
        }
      : null;
  }

  /**
   * The numbers of the given orders, by id, for showing a reference next to a record of another
   * module. It checks no access: the caller only asks about records it may already show.
   */
  async numbers(
    orderIds: Iterable<string | null | undefined>,
    db: PrismaService | TransactionClient = this.prisma,
  ): Promise<Map<string, string>> {
    // Ids from stored JSON (notification data) are not trusted to be ids at all.
    const ids = [...new Set([...orderIds].filter((id): id is string => UUID.test(id ?? '')))];
    if (ids.length === 0) return new Map();
    const rows = await db.order.findMany({
      where: { id: { in: ids } },
      select: { id: true, orderNumber: true },
    });
    return new Map(rows.map((o) => [o.id, orderNumberText(o.orderNumber)]));
  }

  /** One record with its order's number (see [numbered]). */
  async one<T extends { orderId: string | null }>(row: T): Promise<Numbered<T>> {
    return (await this.numbered([row]))[0]!;
  }

  /** [rows] with the number beside each `orderId`; null where a row is about no order. */
  async numbered<T extends { orderId: string | null }>(
    rows: readonly T[],
    db: PrismaService | TransactionClient = this.prisma,
  ): Promise<Numbered<T>[]> {
    const numbers = await this.numbers(
      rows.map((r) => r.orderId),
      db,
    );
    return rows.map((r) => ({
      ...r,
      orderNumber: (r.orderId
        ? (numbers.get(r.orderId) ?? null)
        : null) as Numbered<T>['orderNumber'],
    }));
  }

  /** [numbered] for one page of a list. */
  async numberedPage<T extends { orderId: string | null }>(
    page: Paged<T>,
  ): Promise<Paged<Numbered<T>>> {
    return new Paged(await this.numbered(page.items), page.nextCursor);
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
        orderNumber: true,
        status: true,
        closedAt: true,
      },
    });
    if (!o) return null;
    const { id, orderNumber, ...facts } = o;
    return { orderId: id, orderNumber: orderNumberText(orderNumber), ...facts };
  }
}
