import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { MarketQueries, MarketReadiness } from '../../geo/geo.public.js';
import { selectChain, type Destination, type ProviderAdapter } from '../domain/delivery.js';
import { PROVIDER_ADAPTERS } from './message-router.js';

/**
 * Customers verify their phone before ordering (D-021), so a market needs an SMS chain that
 * reaches its country (D-019). The development provider counts only outside production.
 */
@Injectable()
export class VerificationReadinessCheck implements OnModuleInit {
  constructor(
    private readonly readiness: MarketReadiness,
    private readonly markets: MarketQueries,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(PROVIDER_ADAPTERS) private readonly adapters: readonly ProviderAdapter[],
  ) {}

  onModuleInit(): void {
    this.readiness.register(this);
  }

  async check(marketId: string, db: TransactionClient) {
    const country = (await this.markets.get(marketId, db))?.countryCode ?? undefined;
    // As the router sees it: a market chain applies only to the sole market of its country.
    const sole = country !== undefined && (await this.markets.inCountry(country, db)).length === 1;
    const ok = await this.covers(db, { country, marketId: sole ? marketId : undefined });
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

  private async covers(db: TransactionClient, to: Destination): Promise<boolean> {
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
          marketId: r.marketId,
          operatorId: r.operatorId,
          priority: r.priority,
        })),
      to,
    );
    return chain.some((route) => {
      const adapter = this.adapters.find((a) => a.key === route.adapter);
      // SMS only, as before WhatsApp: it cannot reach a number without that app.
      return adapter?.channels.includes('SMS') === true && !(production && adapter.developmentOnly);
    });
  }
}
