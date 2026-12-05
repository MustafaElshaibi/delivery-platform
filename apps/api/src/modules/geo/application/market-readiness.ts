import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/** One condition a market must meet before it is activated (D-004, D-012, D-011). */
export interface ReadinessItem {
  key: string;
  ok: boolean;
  message: string;
}

/** A check contributed by another module (configuration: cash limit; pricing: default rules). */
export interface MarketReadinessCheck {
  check(marketId: string, db: TransactionClient): Promise<ReadinessItem[]>;
}

/**
 * Market activation readiness (D-004: "future countries and cities must not automatically become
 * active without valid geographical, commercial, financial and operational configuration").
 * Geo cannot depend on pricing or configuration (they depend on geo), so those modules register
 * their checks here at start-up. Without any registered check, readiness fails closed.
 */
@Injectable()
export class MarketReadiness {
  private readonly checks: MarketReadinessCheck[] = [];

  register(check: MarketReadinessCheck): void {
    this.checks.push(check);
  }

  async assess(marketId: string, db: TransactionClient): Promise<ReadinessItem[]> {
    const country = await db.market.findUnique({
      where: { id: marketId },
      select: { country: { select: { code: true, status: true } } },
    });
    const items: ReadinessItem[] = [
      {
        key: 'country',
        ok: country?.country?.status === 'ACTIVE',
        message: country?.country
          ? `Country ${country.country.code} is ${country.country.status === 'ACTIVE' ? 'active' : 'inactive'}`
          : 'The market has no country',
      },
    ];
    if (this.checks.length === 0) {
      items.push({
        key: 'checks',
        ok: false,
        message: 'Commercial and financial checks are not available; activation is refused',
      });
    }
    for (const check of this.checks) items.push(...(await check.check(marketId, db)));
    return items;
  }
}
