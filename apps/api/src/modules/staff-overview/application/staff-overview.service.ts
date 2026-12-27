import { Injectable } from '@nestjs/common';
import {
  type StaffWorkCount,
  type StaffWorkKey,
  StaffWorkRegistry,
} from '../../../platform/staff-work/staff-work.registry.js';
import { CourierAssignmentQueries } from '../../delivery/delivery.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import type { Principal } from '../../identity/identity.public.js';
import { type MarketOrderFigures, OrderFigures } from '../../ordering/ordering.public.js';

/** A week, today included: enough to see whether today is ordinary. */
const DAYS = 7;

export interface StaffOverview {
  generatedAt: Date;
  work: (StaffWorkCount & { key: StaffWorkKey })[];
  markets: (MarketOrderFigures & {
    marketId: string;
    code: string;
    name: string;
    timezone: string;
    couriersOnline: number;
  })[];
}

/**
 * What a member of staff sees first (T-WEB-018): the work that waits for them and how the day is
 * going. Each count comes from the module that owns the table, and only the work the caller has
 * the permission for is counted or named.
 */
@Injectable()
export class StaffOverviewService {
  constructor(
    private readonly work: StaffWorkRegistry,
    private readonly orders: OrderFigures,
    private readonly couriers: CourierAssignmentQueries,
    private readonly markets: MarketQueries,
  ) {}

  async forStaff(principal: Principal): Promise<StaffOverview> {
    const permissions: ReadonlySet<string> = principal.permissions;
    const work: StaffOverview['work'] = [];
    // One after another: this is read every half minute and must not take every connection.
    for (const source of this.work.list()) {
      if (!permissions.has(source.permission)) continue;
      work.push({ key: source.key, ...(await source.count(principal.userId)) });
    }
    const markets = await this.markets.listWithTimezone();
    const figures = await this.orders.byMarket(
      markets.map((m) => ({ marketId: m.id, timezone: m.timezone })),
      DAYS,
    );
    const online = await this.couriers.onlineByMarket();
    return {
      generatedAt: new Date(),
      work,
      markets: markets
        .map(({ id, active, ...m }) => ({
          active,
          marketId: id,
          ...m,
          ...figures.get(id)!,
          couriersOnline: online.get(id) ?? 0,
        }))
        // A market that is not in business shows only while it still has orders.
        .filter((m) => m.active || m.open > 0 || m.days.some((d) => d.placed > 0))
        .map(({ active: _active, ...m }) => m),
    };
  }
}
