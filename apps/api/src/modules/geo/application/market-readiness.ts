import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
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

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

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
      {
        // Customers verify their phone before ordering (D-021), so a market cannot take orders
        // without a code provider (D-019). Today only the development provider exists, which
        // production refuses: production markets stay inactive until a real provider is added.
        key: 'verificationProvider',
        ok: this.env.OTP_PROVIDER !== 'disabled',
        message:
          this.env.OTP_PROVIDER !== 'disabled'
            ? `Verification codes are sent (${this.env.OTP_PROVIDER} provider)`
            : 'No verification code provider is configured (D-019)',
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
