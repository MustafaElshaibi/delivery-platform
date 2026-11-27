import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import { CashReviewService, dayToClose, isOverdue } from '../../payments/payments.public.js';

export interface CourierReconciliationRow {
  courierId: string;
  currency: string;
  collectedMinor: string;
  handedInMinor: string;
  /** In hand: collected − handed in − declared short. */
  heldMinor: string;
  /** courier_cash_in_hand in the books. */
  booksMinor: string;
  /** books − held: non-zero for cash collected before the books existed (not a shortage). */
  differenceMinor: string;
  openShortageMinor: string;
  oldestHeldAt: Date | null;
  overdue: boolean;
}

export interface ReconciliationReport {
  marketId: string;
  currency: string;
  dueAfterHours: number;
  rows: CourierReconciliationRow[];
}

/**
 * Courier cash reconciliation (T-SETTLEMENT-003; D-012): per courier, the cash in hand as payments
 * and handovers record it next to the books, open shortages and how long the oldest cash has been
 * held against the `courier.cash_remittance` policy (daily by default). The daily run writes one
 * record per courier, market and local day (the courier's city): it only flags, never posts or
 * declares a shortage. Shared by the API (screen) and the worker (daily run).
 */
@Injectable()
export class CashReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly review: CashReviewService,
    private readonly policies: PolicyResolver,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CashReconciliationService.name);
  }

  async report(marketId: string, now: Date = new Date()): Promise<ReconciliationReport> {
    const market = await this.markets.get(marketId);
    const currency = market?.currencyCode ?? '';
    const { dueAfterHours } = await this.policies.require('courier.cash_remittance', { marketId });
    const rows: CourierReconciliationRow[] = [];
    for (const courierId of await this.review.couriersWithCash(marketId)) {
      const f = await this.review.figures(this.prisma, courierId, marketId);
      const books = await this.review.booksFor(courierId, marketId, currency);
      rows.push({
        courierId,
        currency,
        collectedMinor: f.collectedMinor.toString(),
        handedInMinor: f.handedInMinor.toString(),
        heldMinor: f.heldMinor.toString(),
        booksMinor: books.toString(),
        differenceMinor: (books - f.heldMinor).toString(),
        openShortageMinor: f.openShortageMinor.toString(),
        oldestHeldAt: f.oldestHeldAt,
        overdue: isOverdue(f.oldestHeldAt, now, dueAfterHours),
      });
    }
    rows.sort(
      (a, b) =>
        Number(b.overdue) - Number(a.overdue) ||
        (BigInt(b.heldMinor) > BigInt(a.heldMinor)
          ? 1
          : BigInt(b.heldMinor) < BigInt(a.heldMinor)
            ? -1
            : 0),
    );
    return { marketId, currency, dueAfterHours, rows };
  }

  /**
   * The daily run: for every courier with cash in a market, closes the previous local day in the
   * courier's city once (unique per courier, market and day). Returns how many records it wrote.
   */
  async runDaily(now: Date = new Date()): Promise<{ written: number; overdue: number }> {
    let written = 0;
    let overdue = 0;
    for (const marketId of await this.review.marketsWithCash()) {
      const market = await this.markets.get(marketId);
      if (!market) continue;
      const { dueAfterHours } = await this.policies.require('courier.cash_remittance', {
        marketId,
      });
      const couriers = await this.review.couriersWithCash(marketId);
      const profiles = await this.prisma.courierProfile.findMany({
        where: { userId: { in: couriers } },
        select: { userId: true, cityId: true },
      });
      const zones = await this.cities.timezones([...new Set(profiles.map((p) => p.cityId))]);
      const cityOf = new Map(profiles.map((p) => [p.userId, p.cityId]));
      const timezoneOf = (id: string) => zones.get(cityOf.get(id) ?? '') ?? 'UTC';
      // Days already recorded are skipped before any figure is computed: hourly runs stay cheap.
      const dates = [...new Set(couriers.map((id) => dayToClose(now, timezoneOf(id))))];
      const done = await this.prisma.courierCashReconciliation.findMany({
        where: { marketId, businessDate: { in: dates.map((d) => new Date(`${d}T00:00:00Z`)) } },
        select: { courierId: true, businessDate: true },
      });
      const recorded = new Set(
        done.map((r) => `${r.courierId}|${r.businessDate.toISOString().slice(0, 10)}`),
      );
      for (const courierId of couriers) {
        try {
          const timezone = timezoneOf(courierId);
          if (recorded.has(`${courierId}|${dayToClose(now, timezone)}`)) continue;
          const f = await this.review.figures(this.prisma, courierId, marketId);
          const books = await this.review.booksFor(courierId, marketId, market.currencyCode);
          const late = isOverdue(f.oldestHeldAt, now, dueAfterHours);
          const wrote = await this.review.recordDay(this.prisma, {
            courierId,
            marketId,
            currency: market.currencyCode,
            businessDate: dayToClose(now, timezone),
            timezone,
            heldMinor: f.heldMinor,
            booksMinor: books,
            openShortageMinor: f.openShortageMinor,
            oldestHeldAt: f.oldestHeldAt,
            dueAfterHours,
            overdue: late,
          });
          if (wrote) {
            written += 1;
            if (late) overdue += 1;
          }
        } catch (err) {
          this.logger.warn({ err, courierId, marketId }, 'Daily cash reconciliation failed');
        }
      }
    }
    return { written, overdue };
  }
}
