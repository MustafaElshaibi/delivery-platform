import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keysetScan } from '../../../common/pagination/keyset-scan.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { AddressQueries } from '../../customers/customers.public.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { AccountDirectory, type AccountFilter } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { orderNumberText } from '../domain/order-number.js';

export const DIRECTORY_PAGE = 25;
const RECENT = 10;

export interface CustomerDirectoryFilter {
  q?: string;
  /** Has ordered in the market, or has a saved address bound to it. */
  marketId?: string;
  phoneVerified?: boolean;
  /** Blocked from new cash orders by the no-show review (D-021). */
  cashBlocked?: boolean;
  suspended?: boolean;
  cursor?: string;
  limit?: number;
}

/**
 * The staff directory of customers (T-WEB-006). Read-only. Lists carry masked contact details and
 * no address; opening a profile shows saved addresses and is audited (D-023).
 */
@Injectable()
export class CustomerDirectoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountDirectory,
    private readonly addresses: AddressQueries,
    private readonly deliveries: DeliveryService,
    private readonly markets: MarketQueries,
    private readonly merchants: MerchantQueries,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
  ) {}

  async options() {
    const markets = await this.markets.list();
    return { markets: markets.map((m) => ({ id: m.id, code: m.code, name: m.name })) };
  }

  async list(filter: CustomerDirectoryFilter) {
    this.accounts.assertSearch(filter.q);
    const account: AccountFilter = {
      role: 'CUSTOMER',
      q: filter.q,
      matchEmail: true,
      suspended: filter.suspended,
      phoneVerified: filter.phoneVerified,
    };
    const blocked = await this.blockedCustomers();
    // Blocked customers are few, so that filter pages them instead of every account.
    const sorted = filter.cashBlocked ? [...blocked].sort().reverse() : [];
    const page = await keysetScan({
      after: filter.cursor,
      limit: filter.limit ?? DIRECTORY_PAGE,
      next: async (after, take) =>
        filter.cashBlocked
          ? sorted.filter((id) => !after || id < after).slice(0, take)
          : this.accounts.page(account, after, take),
      keep: async (ids) => {
        let kept = filter.cashBlocked
          ? [...(await this.accounts.matching(ids, account))]
          : ids.filter((id) => filter.cashBlocked === undefined || !blocked.has(id));
        if (filter.marketId && kept.length) {
          const [ordered, saved] = await Promise.all([
            this.prisma.order.findMany({
              where: { marketId: filter.marketId, customerId: { in: kept } },
              distinct: ['customerId'],
              select: { customerId: true },
            }),
            this.addresses.usersWithAddressIn(filter.marketId, kept),
          ]);
          const inMarket = new Set([...ordered.map((o) => o.customerId), ...saved]);
          kept = kept.filter((id) => inMarket.has(id));
        }
        return new Set(kept);
      },
    });
    const summaries = await this.accounts.summaries(page.ids);
    return {
      items: page.ids.flatMap((id) => {
        const s = summaries.get(id);
        return s ? [{ ...s, cashBlocked: blocked.has(id) }] : [];
      }),
      nextCursor: page.nextCursor,
    };
  }

  async profile(customerId: string, actor: { userId: string; requestId: string | null }) {
    const isCustomer = await this.accounts.matching([customerId], { role: 'CUSTOMER' });
    const summary = (await this.accounts.summaries([customerId])).get(customerId);
    if (!summary || !isCustomer.has(customerId)) {
      throw new DomainError('NOT_FOUND', 'USER_NOT_FOUND', 'This account does not exist.');
    }
    const [orders, addresses, lifts] = await Promise.all([
      this.prisma.order.findMany({
        where: { customerId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: RECENT,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          storeId: true,
          marketId: true,
          paymentMethod: true,
          currency: true,
          payableMinor: true,
          createdAt: true,
        },
      }),
      this.addresses.listForStaff(customerId),
      this.prisma.cashBlockLift.findMany({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'customer.profile_viewed',
      resourceType: 'user',
      resourceId: customerId,
      requestId: actor.requestId,
    });
    const names = await this.merchants.storeNames(orders.map((o) => o.storeId));
    const staff = await this.accounts.summaries(lifts.map((l) => l.liftedBy));
    const exponents = new Map<string, number>();
    for (const id of new Set(orders.map((o) => o.marketId))) {
      exponents.set(id, (await this.markets.get(id))?.currencyExponent ?? 0);
    }
    return {
      userId: customerId,
      displayName: summary.displayName,
      phoneVerified: summary.phoneVerified,
      suspended: summary.suspended,
      createdAt: summary.createdAt,
      recentOrders: orders.map((o) => ({
        orderId: o.id,
        orderNumber: orderNumberText(o.orderNumber),
        status: o.status,
        storeName: names.get(o.storeId) ?? '',
        paymentMethod: o.paymentMethod,
        currency: o.currency,
        currencyExponent: exponents.get(o.marketId) ?? 0,
        payableMinor: o.payableMinor.toString(),
        createdAt: o.createdAt,
      })),
      addresses,
      cashBlockLifts: lifts.map((l) => ({
        liftedBy: l.liftedBy,
        liftedByName: staff.get(l.liftedBy)?.displayName ?? '',
        reason: l.reason,
        createdAt: l.createdAt,
      })),
    };
  }

  /** The block is computed, never stored: the same rule as CashBlockService.status (D-021). */
  private async blockedCustomers(): Promise<Set<string>> {
    const policy = await this.policies.require('customer.no_show_review', {});
    const clock = await this.prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const failures = await this.deliveries.customerFaultFailures(
      new Date(clock[0]!.now.getTime() - policy.windowDays * 86_400_000),
    );
    if (failures.length === 0) return new Set();
    const orders = await this.prisma.order.findMany({
      where: { id: { in: failures.map((f) => f.orderId) }, status: 'FULFILLMENT_FAILED' },
      select: { id: true, customerId: true },
    });
    const customerOf = new Map(orders.map((o) => [o.id, o.customerId]));
    const lifts = await this.prisma.cashBlockLift.groupBy({
      by: ['customerId'],
      where: { customerId: { in: [...new Set(customerOf.values())] } },
      _max: { createdAt: true },
    });
    const liftedAt = new Map(lifts.map((l) => [l.customerId, l._max.createdAt]));
    const counts = new Map<string, number>();
    for (const failure of failures) {
      const customerId = customerOf.get(failure.orderId);
      if (!customerId) continue;
      const lift = liftedAt.get(customerId);
      if (lift && !(failure.resolvedAt && failure.resolvedAt > lift)) continue;
      counts.set(customerId, (counts.get(customerId) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n >= policy.noShows).map(([id]) => id));
  }
}
