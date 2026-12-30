import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { catalogueAccount } from '../domain/account-catalogue.js';

export interface PartyAccounts {
  marketId: string;
  ownerType: 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE';
  /** Only those with this account. */
  code?: string;
}

export interface MarketAccount {
  code: string;
  nameAr: string;
  nameEn: string;
  ownerType: 'PLATFORM' | 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE';
  /** Accounts of this code: one for the platform, one per party otherwise. */
  accounts: number;
}

/** Which accounts a market has and whose they are, so that staff choose instead of typing ids. */
@Injectable()
export class LedgerParties {
  constructor(private readonly prisma: PrismaService) {}

  /** The accounts used in a market, by code. */
  async accountsOf(marketId: string): Promise<MarketAccount[]> {
    const rows = await this.prisma.ledgerAccount.groupBy({
      by: ['code', 'ownerType'],
      where: { marketId },
      _count: { _all: true },
      orderBy: [{ code: 'asc' }, { ownerType: 'asc' }],
    });
    return rows.map((r) => {
      const known = catalogueAccount(r.code);
      return {
        code: r.code,
        nameAr: known?.nameAr ?? r.code,
        nameEn: known?.nameEn ?? r.code,
        ownerType: r.ownerType,
        accounts: r._count._all,
      };
    });
  }

  /** The parties with such an account when they are at most `most`, else null. */
  async few(where: PartyAccounts, most: number): Promise<string[] | null> {
    const rows = await this.prisma.ledgerAccount.findMany({
      where,
      distinct: ['ownerId'],
      take: most + 1,
      select: { ownerId: true },
    });
    return rows.length > most ? null : rows.flatMap((r) => r.ownerId ?? []);
  }

  /** The ids among `ids` with such an account. */
  async among(where: PartyAccounts, ids: readonly string[]): Promise<Set<string>> {
    const rows = await this.prisma.ledgerAccount.findMany({
      where: { ...where, ownerId: { in: [...ids] } },
      distinct: ['ownerId'],
      select: { ownerId: true },
    });
    return new Set(rows.flatMap((r) => r.ownerId ?? []));
  }
}
