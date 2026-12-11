import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { MarketReadiness, type ReadinessItem } from '../../geo/geo.public.js';
import { PricingRulesService } from '../../pricing/pricing.public.js';
import { PolicyResolver } from './policy-resolver.js';

/**
 * Commercial and financial conditions for activating a market (D-004, D-012, D-011, D-018): a
 * payment method, a courier cash limit at market scope, and current default delivery-fee and commission rules. Registered
 * with geo's MarketReadiness, which fails closed without it.
 */
@Injectable()
export class MarketReadinessChecks implements OnModuleInit {
  constructor(
    private readonly readiness: MarketReadiness,
    private readonly policies: PolicyResolver,
    private readonly pricing: PricingRulesService,
  ) {}

  onModuleInit(): void {
    this.readiness.register({ check: (marketId, db) => this.check(marketId, db) });
  }

  private async check(marketId: string, db: TransactionClient): Promise<ReadinessItem[]> {
    const limit = await this.policies.get('courier.cash_limit', { marketId }, db);
    const methods = await this.policies.require('payment.methods', { marketId }, db);
    const rules = await this.pricing.marketDefaults(marketId, db);
    return [
      {
        key: 'paymentMethods',
        ok: methods.cashOnDelivery || methods.card === true,
        message:
          methods.cashOnDelivery || methods.card === true
            ? 'A payment method is available'
            : 'No payment method is available: turn on cash on delivery or card payment (D-018)',
      },
      {
        key: 'cashLimit',
        ok: limit !== null,
        message: limit
          ? 'A courier cash limit is configured'
          : 'Finance must set the courier cash limit for this market (D-012)',
      },
      {
        key: 'deliveryFee',
        ok: rules.deliveryFee,
        message: rules.deliveryFee
          ? 'A default delivery-fee rule applies'
          : 'Finance must add a current market delivery-fee rule',
      },
      {
        key: 'commission',
        ok: rules.commission,
        message: rules.commission
          ? 'A default commission rule applies'
          : 'Finance must add a current market commission rule',
      },
    ];
  }
}
