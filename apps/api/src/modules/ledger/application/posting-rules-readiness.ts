import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { MarketReadiness, type ReadinessItem } from '../../geo/geo.public.js';
import { refusedInProduction } from '../domain/posting-rules/gate.js';
import { onlineCompletionRules, unapprovedRules } from '../domain/posting-rules/readiness.js';
import { currentVersion, POSTING_RULES } from '../domain/posting-rules/registry.js';
import type { AnyPostingRule } from '../domain/posting-rules/rule.js';
import { POSTING_RULE_REGISTRY } from './posting.service.js';

/**
 * Market activation in production fails while a rule the market would use has no accounting
 * approval (settlement-lifecycle §8.3). Outside production the check adds nothing.
 */
@Injectable()
export class PostingRulesReadiness implements OnModuleInit {
  private readonly rules: readonly AnyPostingRule[];

  constructor(
    private readonly readiness: MarketReadiness,
    private readonly policies: PolicyResolver,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Optional() @Inject(POSTING_RULE_REGISTRY) rules?: readonly AnyPostingRule[],
  ) {
    this.rules = rules ?? POSTING_RULES;
  }

  onModuleInit(): void {
    this.readiness.register(this);
  }

  async check(marketId: string, db: TransactionClient): Promise<ReadinessItem[]> {
    if (this.env.NODE_ENV !== 'production') return [];
    const scope = { marketId };
    const methods = await this.policies.require('payment.methods', scope, db);
    const storeCourier = await this.policies.get('payments.online_store_courier', scope, db);
    const adjustments = await this.policies.get('ledger.adjustments', scope, db);
    const office = await this.policies.get('accounting.office_cash', scope, db);
    const claims = await this.policies.get('orders.item_claims', scope, db);
    const { keys } = unapprovedRules(this.rules, {
      cashOnDelivery: methods.cashOnDelivery,
      card: methods.card === true,
      onlineStoreCourier: storeCourier?.enabled === true,
      adjustments: (adjustments?.enabledTemplates.length ?? 0) > 0,
      officeCash: Object.values(office ?? {}).some((v) => v === true),
      itemClaims: claims?.enabled === true,
    });
    const items: ReadinessItem[] = [
      {
        key: 'postingRules',
        ok: keys.length === 0,
        message:
          keys.length === 0
            ? 'Every posting rule in use has accounting approval'
            : `An accountant has not approved ${keys.length} posting rules this market would use: ${keys.join(', ')}`,
      },
    ];
    if (methods.card === true) {
      const needed = onlineCompletionRules(
        storeCourier?.enabled === true ? 'STORE_FIRST_THEN_PLATFORM' : 'PLATFORM_ONLY',
      );
      const blocked = needed.filter((key) => {
        const rule = currentVersion(key, this.rules);
        return !rule || refusedInProduction(rule);
      });
      items.push({
        key: 'onlinePaymentRules',
        ok: blocked.length === 0,
        message:
          blocked.length === 0
            ? 'Online payment can be offered: its completion rules have accounting approval'
            : `Online payment is not offered at checkout until an accountant approves: ${blocked.join(', ')}`,
      });
    }
    return items;
  }
}
