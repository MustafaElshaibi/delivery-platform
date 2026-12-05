import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { MarketReadiness } from '../../geo/geo.public.js';
import { selectChain, type ProviderAdapter } from '../domain/delivery.js';
import { PROVIDER_ADAPTERS } from './message-router.js';

/**
 * Customers verify their phone before ordering (D-021), so a market needs an SMS chain that
 * reaches its country (D-019). The development provider counts only outside production.
 */
@Injectable()
export class VerificationReadinessCheck implements OnModuleInit {
  constructor(
    private readonly readiness: MarketReadiness,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(PROVIDER_ADAPTERS) private readonly adapters: readonly ProviderAdapter[],
  ) {}

  onModuleInit(): void {
    this.readiness.register(this);
  }

  async check(marketId: string, db: TransactionClient) {
    const market = await db.market.findUnique({
      where: { id: marketId },
      select: { country: { select: { code: true } } },
    });
    const ok = await this.covers(db, market?.country?.code);
    return [
      {
        key: 'verificationProvider',
        ok,
        message: ok
          ? 'Verification codes can be sent'
          : 'No verification code provider reaches this country (D-019)',
      },
    ];
  }

  private async covers(db: TransactionClient, country: string | undefined): Promise<boolean> {
    const rows = await db.messageRoute.findMany({
      where: { channel: 'SMS' },
      include: { provider: true },
    });
    const production = this.env.NODE_ENV === 'production';
    // Same rule as the router: no route at all means the development provider, if switched on.
    if (rows.length === 0) return !production && this.env.OTP_PROVIDER === 'dev';
    const chain = selectChain(
      rows
        .filter((r) => r.provider.enabled)
        .map((r) => ({
          providerCode: r.provider.code,
          adapter: r.provider.adapter,
          country: r.country,
          priority: r.priority,
        })),
      country,
    );
    return chain.some((route) => {
      const adapter = this.adapters.find((a) => a.key === route.adapter);
      return adapter !== undefined && !(production && adapter.developmentOnly);
    });
  }
}
