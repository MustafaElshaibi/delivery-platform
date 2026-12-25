import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  type MerchantDocumentTypeValue,
  missingDocuments,
  type StoreTypeSummary,
} from '../domain/store-types.js';
import type { InventoryModeValue } from './store.service.js';

export interface StoreTypeFacts extends StoreTypeSummary {
  id: string;
  status: 'ACTIVE' | 'INACTIVE';
  defaultInventoryMode: InventoryModeValue;
  asksMissingItems: boolean;
  hidesAddress: boolean;
  regulated: boolean;
  requiredDocuments: MerchantDocumentTypeValue[];
}

/** Prisma condition: the branch's type is active and enabled in this market. */
export const offeredIn = (marketId: string) => ({
  status: 'ACTIVE' as const,
  markets: { some: { marketId, enabled: true } },
});

/**
 * Store type facts (D-068, ADR-0046): whether a type is offered in a market, and the documents it
 * asks of a merchant. The one place that decides it, for branches, browsing and quotes.
 */
@Injectable()
export class StoreTypeQueries {
  constructor(private readonly prisma: PrismaService) {}

  async byCode(code: string, db: TransactionClient = this.prisma): Promise<StoreTypeFacts | null> {
    return db.storeType.findUnique({ where: { code } });
  }

  /** Every type, for pickers in other modules' admin screens. */
  async list(): Promise<{ code: string; name: string; nameAr: string; status: string }[]> {
    return this.prisma.storeType.findMany({
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { code: true, name: true, nameAr: true, status: true },
    });
  }

  /** The types offered in a market (active and enabled there), in their order. */
  async offeredList(
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ code: string; name: string; nameAr: string }[]> {
    return db.storeType.findMany({
      where: offeredIn(marketId),
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { code: true, name: true, nameAr: true },
    });
  }

  /**
   * The types a person may name when adding a store, per market: active, enabled there and not
   * regulated (a regulated kind is set up by the platform team, D-069).
   */
  async openForApplications(): Promise<(StoreTypeSummary & { marketId: string })[]> {
    const rows = await this.prisma.storeType.findMany({
      where: { status: 'ACTIVE', regulated: false },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        code: true,
        name: true,
        nameAr: true,
        icon: true,
        markets: { where: { enabled: true }, select: { marketId: true } },
      },
    });
    return rows.flatMap(({ markets, ...type }) =>
      markets.map((m) => ({ ...type, marketId: m.marketId })),
    );
  }

  /** Type facts by code, for lists. */
  async byCodes(codes: readonly string[]): Promise<Map<string, StoreTypeFacts>> {
    const rows = await this.prisma.storeType.findMany({
      where: { code: { in: [...new Set(codes)] } },
    });
    return new Map(rows.map((r) => [r.code, r]));
  }

  /** The type when it is offered in the market (active and enabled there), else null. */
  async offered(
    code: string,
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<StoreTypeFacts | null> {
    return db.storeType.findFirst({ where: { code, ...offeredIn(marketId) } });
  }

  /** The type's required documents the merchant has no ACCEPTED one of. */
  async missingDocumentsOf(
    merchantId: string,
    type: StoreTypeFacts,
    db: TransactionClient = this.prisma,
  ): Promise<MerchantDocumentTypeValue[]> {
    if (type.requiredDocuments.length === 0) return [];
    const rows = await db.merchantDocument.findMany({
      where: { merchantId, status: 'ACCEPTED', type: { in: type.requiredDocuments } },
      select: { type: true },
    });
    return missingDocuments(
      type.requiredDocuments,
      rows.map((r) => r.type),
    );
  }

  /**
   * A new order (quote or order creation) needs the type offered in the market, and for a
   * regulated type its documents still accepted. Customers are told only that the store takes no
   * orders. Placed orders are not asked again.
   */
  async assertOrderable(
    store: { kind: string; merchantId: string; marketId: string },
    db: TransactionClient = this.prisma,
  ): Promise<StoreTypeFacts> {
    const type = await this.offered(store.kind, store.marketId, db);
    if (
      !type ||
      (type.regulated && (await this.missingDocumentsOf(store.merchantId, type, db)).length)
    ) {
      throw new DomainError(
        'RULE_VIOLATION',
        'STORE_UNAVAILABLE',
        'This store is not taking orders.',
      );
    }
    return type;
  }

  /** Opening a branch: the type is offered and every required document is accepted. */
  async assertMayOpen(
    store: { kind: string; merchantId: string; marketId: string },
    db: TransactionClient = this.prisma,
  ): Promise<void> {
    const type = await this.offered(store.kind, store.marketId, db);
    if (!type) throw typeNotAvailable(store.kind);
    const missing = await this.missingDocumentsOf(store.merchantId, type, db);
    if (missing.length > 0) {
      throw new DomainError(
        'RULE_VIOLATION',
        'STORE_DOCUMENTS_REQUIRED',
        'This type of branch needs accepted documents before it can open.',
        missing.map((type) => ({ field: 'requiredDocuments', issue: type })),
      );
    }
  }
}

export const typeNotAvailable = (code: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'STORE_TYPE_NOT_AVAILABLE',
    'This store type is not offered in the market of the merchant.',
    [{ field: 'kind', issue: code }],
  );
