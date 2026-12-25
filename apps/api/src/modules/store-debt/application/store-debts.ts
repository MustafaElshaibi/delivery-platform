import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver, type PolicyScope } from '../../configuration/configuration.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { LedgerSettlementReader } from '../../ledger/ledger.public.js';
import {
  type DebtEffect,
  debtEffect,
  debtOf,
  type DebtState,
  debtState,
} from '../domain/store-debt.js';

export interface StoreAccount {
  currency: string;
  exponent: number;
  debtMinor: bigint;
  limitMinor: bigint | null;
  warnAtPercent: number | null;
  /** Where the limit comes from; null without one. */
  limitScope: PolicyScope | null;
  state: DebtState;
}

interface Party {
  merchantId: string;
  marketId: string;
}

/**
 * What a store owes the platform in its market against the limit of `merchant.debt_limit`
 * (D-074). The debt is the books (merchant_receivable minus merchant_payable), read through the
 * ledger's read port; the commission of deliveries still in progress is not in them yet. The check
 * takes no lock: two orders at once may both pass just below the limit (a soft limit).
 */
@Injectable()
export class StoreDebts {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerSettlementReader,
    private readonly policies: PolicyResolver,
    private readonly markets: MarketQueries,
  ) {}

  async account(party: Party, db: TransactionClient = this.prisma): Promise<StoreAccount> {
    const market = await this.markets.get(party.marketId, db);
    if (!market) throw new Error(`market ${party.marketId} is missing`);
    const { value, source } = await this.policies.resolve('merchant.debt_limit', party, db);
    // The policy writer refuses another currency; one found here is not comparable.
    const limit = value?.limit.currency === market.currencyCode ? value : null;
    const position = await this.ledger.positionOf(
      db,
      {
        marketId: party.marketId,
        currency: market.currencyCode,
        ownerType: 'MERCHANT',
        codes: ['merchant_payable', 'merchant_receivable'],
      },
      party.merchantId,
    );
    const debtMinor = debtOf(position);
    const limitMinor = limit ? BigInt(limit.limit.amountMinor) : null;
    return {
      currency: market.currencyCode,
      exponent: market.currencyExponent,
      debtMinor,
      limitMinor,
      warnAtPercent: limit?.warnAtPercent ?? null,
      limitScope: limit ? (source?.scope ?? null) : null,
      state: debtState(debtMinor, limitMinor, limit?.warnAtPercent ?? 100),
    };
  }

  /** What a new order (or a dispatch) at a branch meets. Cheap when no limit is set. */
  async effectFor(
    store: Party & { deliveryMode: Parameters<typeof debtEffect>[0] },
    db: TransactionClient = this.prisma,
  ): Promise<DebtEffect> {
    if (store.deliveryMode === 'PLATFORM_ONLY') return 'NONE';
    const party = { merchantId: store.merchantId, marketId: store.marketId };
    if (!(await this.policies.get('merchant.debt_limit', party, db))) return 'NONE';
    const { state } = await this.account(party, db);
    const cashLimit = await this.policies.get(
      'courier.cash_limit',
      { marketId: store.marketId },
      db,
    );
    return debtEffect(store.deliveryMode, state === 'OVER', cashLimit !== null);
  }
}
