import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  LaterOrders,
  type WindowTimes,
  type WindowView,
  windowView,
} from '../../merchants/merchants.public.js';
import type { PricedWindow } from '../../pricing/pricing.public.js';
import { LATER_OPEN_STATUSES, WINDOW_HOLDING_STATUSES } from '../domain/later-order.js';
import { CashOrderLimits } from './cash-order-limits.service.js';

export interface OfferedWindow extends WindowView {
  /** Until when cancelling stays free once the store accepted. */
  cancellationDeadline: Date;
}

export interface OfferedWindows {
  /** False when the store takes no order for a later time. */
  offered: boolean;
  windows: OfferedWindow[];
}

const windowFull = () =>
  new DomainError(
    'RULE_VIOLATION',
    'DELIVERY_WINDOW_FULL',
    'This delivery time is full. Choose another one.',
  );

/**
 * What ordering decides about orders for a later time: places per window (D-107), who may pay
 * cash (D-111) and how many may be open (D-112).
 */
@Injectable()
export class LaterOrderRules {
  constructor(
    private readonly prisma: PrismaService,
    private readonly laterOrders: LaterOrders,
    private readonly cashLimits: CashOrderLimits,
  ) {}

  /** The windows a customer can choose for a store now; full ones are left out. */
  async offered(storeId: string): Promise<OfferedWindows> {
    const clock = await this.prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const now = clock[0]!.now;
    const facts = await this.laterOrders.facts(storeId, this.prisma, now);
    if (facts.reason) return { offered: false, windows: [] };
    const windows = this.laterOrders.windowsOf(facts, now);
    const taken = await this.taken(this.prisma, storeId, windows);
    return {
      offered: true,
      windows: windows
        .filter((w) => taken(w) < facts.ordersPerWindow)
        .map((w) => ({
          ...windowView(w, facts.store.timeZone),
          cancellationDeadline: w.cancellationDeadline,
        })),
    };
  }

  /** D-111: cash for a later time asks for completed orders first. */
  async assertCashEligible(
    db: TransactionClient,
    customerId: string,
    window: PricedWindow,
  ): Promise<void> {
    const completed = await db.order.count({ where: { customerId, status: 'COMPLETED' } });
    if (completed >= window.completedOrdersForCash) return;
    throw new DomainError(
      'RULE_VIOLATION',
      'CASH_LATER_ORDER_NOT_ELIGIBLE',
      'Cash for a later time needs a completed order first.',
      [{ issue: `at least ${window.completedOrdersForCash} completed order(s)` }],
    );
  }

  /**
   * D-112: later orders have their own allowance. The caller holds the per-customer lock, so
   * parallel placements cannot pass it.
   */
  async assertAllowance(
    db: TransactionClient,
    customerId: string,
    marketId: string,
    window: PricedWindow,
  ): Promise<void> {
    const { established } = await this.cashLimits.standing(db, customerId, marketId);
    const limit = established ? window.establishedOpenOrders : window.newOpenOrders;
    const open = await db.order.count({
      where: { customerId, windowStart: { not: null }, status: { in: LATER_OPEN_STATUSES } },
    });
    if (open < limit) return;
    throw new DomainError(
      'RULE_VIOLATION',
      'LATER_ORDER_LIMIT',
      'You already have an open order for a later time.',
      [{ issue: `at most ${limit} open later order(s)` }],
    );
  }

  /** Told early at the quote; placement asks again with `lock`. */
  async assertRoom(db: TransactionClient, storeId: string, window: PricedWindow): Promise<void> {
    if ((await this.taken(db, storeId, [window]))(window) >= window.ordersPerWindow) {
      throw windowFull();
    }
  }

  /**
   * The last place of a window goes to one order: placements of one store queue on this lock
   * until the winner commits. Taken after the per-customer lock, everywhere in this order.
   */
  async takePlace(tx: TransactionClient, storeId: string, window: PricedWindow): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`later-orders:${storeId}`}))`;
    await this.assertRoom(tx, storeId, window);
  }

  /** How many orders hold a place in each window (any overlap, so a changed length counts). */
  private async taken(
    db: TransactionClient,
    storeId: string,
    windows: readonly WindowTimes[],
  ): Promise<(w: WindowTimes) => number> {
    if (windows.length === 0) return () => 0;
    const orders = await db.order.findMany({
      where: {
        storeId,
        status: { in: WINDOW_HOLDING_STATUSES },
        windowStart: { lt: windows.at(-1)!.endsAt },
        windowEnd: { gt: windows[0]!.startsAt },
      },
      select: { windowStart: true, windowEnd: true },
    });
    return (w) =>
      orders.filter((o) => o.windowStart! < w.endsAt && o.windowEnd! > w.startsAt).length;
  }
}
