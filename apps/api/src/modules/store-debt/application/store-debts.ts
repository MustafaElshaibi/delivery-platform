import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  PolicyResolver,
  type PolicyScope,
  type ResolvedPolicy,
} from '../../configuration/configuration.public.js';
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

/** The most debtors one list answers; `total` says how many there are. */
export const DEBTORS_CAP = 100;

export interface DebtorList {
  currency: string;
  exponent: number;
  /** The market's own limit, without any store's override; null without one. */
  marketLimitMinor: bigint | null;
  total: number;
  items: (StoreAccount & { merchantId: string })[];
}

const booksOf = (marketId: string, currency: string) =>
  ({
    marketId,
    currency,
    ownerType: 'MERCHANT',
    codes: ['merchant_payable', 'merchant_receivable'],
  }) as const;

function judge(
  market: { currencyCode: string; currencyExponent: number },
  { value, source }: ResolvedPolicy<'merchant.debt_limit'>,
  debtMinor: bigint,
): StoreAccount {
  // The policy writer refuses another currency; one found here is not comparable.
  const limit = value?.limit.currency === market.currencyCode ? value : null;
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
    const resolved = await this.policies.resolve('merchant.debt_limit', party, db);
    const position = await this.ledger.positionOf(
      db,
      booksOf(party.marketId, market.currencyCode),
      party.merchantId,
    );
    return judge(market, resolved, debtOf(position));
  }

  /** Every store that owes something in a market, the largest debt first (three reads). */
  async debtors(marketId: string, db: TransactionClient = this.prisma): Promise<DebtorList> {
    const market = await this.markets.get(marketId, db);
    if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    const owing = (await this.ledger.positions(db, booksOf(marketId, market.currencyCode)))
      .map((p) => ({ merchantId: p.ownerId, debtMinor: debtOf(p.amountMinor) }))
      .filter((p) => p.debtMinor > 0n)
      .sort((a, b) =>
        a.debtMinor === b.debtMinor
          ? a.merchantId.localeCompare(b.merchantId)
          : a.debtMinor > b.debtMinor
            ? -1
            : 1,
      );
    const page = owing.slice(0, DEBTORS_CAP);
    // The market's own value is the first context; the stores' follow, all in one query.
    const [own, ...limits] = await this.policies.resolveMany(
      'merchant.debt_limit',
      [{ marketId }, ...page.map((p) => ({ marketId, merchantId: p.merchantId }))],
      db,
    );
    return {
      currency: market.currencyCode,
      exponent: market.currencyExponent,
      marketLimitMinor: judge(market, own!, 0n).limitMinor,
      total: owing.length,
      items: page.map((p, i) => ({
        merchantId: p.merchantId,
        ...judge(market, limits[i]!, p.debtMinor),
      })),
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
