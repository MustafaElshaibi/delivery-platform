import { Injectable } from '@nestjs/common';
import { calendarPeriod, calendarToday } from '../../../platform/database/calendar-period.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  MembershipAccess,
  type MemberPrincipal,
  StoreService,
} from '../../merchants/merchants.public.js';
import type { SalesPeriod } from '../domain/sales-period.js';
import { SalesQueries, totalsView, withSalesMinor } from './sales-queries.js';

/**
 * The sales of one branch for its owner and managers (T-MERCHANT-011, D-073b). Read only.
 * What counts as an order and a sale: SalesQueries.
 */
@Injectable()
export class StoreSales {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MembershipAccess,
    private readonly stores: StoreService,
    private readonly queries: SalesQueries,
  ) {}

  async forMember(who: MemberPrincipal, storeId: string, days: SalesPeriod) {
    await this.access.forStore(who, storeId, 'sales.view', { write: false });
    const { timezone, currency } = await this.stores.view(storeId);
    const { before, today } = await calendarToday(this.prisma, timezone, days - 1);
    const p = await calendarPeriod(this.prisma, timezone, before, today);
    const scope = { storeIds: [storeId] };
    // One snapshot for every query, so an order that moves meanwhile cannot make them disagree.
    const read = await this.prisma.$transaction(
      [
        this.queries.totals(scope, p.start, p.end),
        this.queries.totals(scope, p.previousStart, p.previousEnd),
        this.queries.byDay(scope, p),
        this.queries.byHour(scope, p),
        this.queries.products(scope, p),
        this.queries.closures(scope, p.start, p.end),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const [[current], [previous], byDay, byHour, products, closures] = read;
    return {
      days,
      timezone,
      currency,
      current: totalsView(current!),
      previous: totalsView(previous!),
      byDay: byDay.map(withSalesMinor),
      byHour,
      products: products.map(({ storeId: _storeId, ...product }) => withSalesMinor(product)),
      // Why the store itself said no. Why others cancelled is between them and support.
      rejections: closures.flatMap(({ status, ...c }) => (status === 'REJECTED' ? [c] : [])),
    };
  }
}
