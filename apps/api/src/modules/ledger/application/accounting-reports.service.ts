import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { ACCOUNT_CATALOGUE, catalogueAccount } from '../domain/account-catalogue.js';
import { csvRow, formatMinor, trialBalanceTotals } from '../domain/report-format.js';

@Injectable()
export class AccountingReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async market(marketId: string, currency: string) {
    const market = await this.prisma.market.findUnique({
      where: { id: marketId },
      select: { currencyCode: true, currency: { select: { exponent: true } } },
    });
    if (!market || market.currencyCode !== currency) {
      throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market and currency not found.');
    }
    return market.currency.exponent;
  }

  async validateMarket(marketId: string, currency: string): Promise<void> {
    await this.market(marketId, currency);
  }

  async trialBalance(marketId: string, currency: string, asOf: Date) {
    await this.market(marketId, currency);
    const rows = await this.prisma.$queryRaw<
      {
        code: string;
        owner_type: string;
        owner_id: string | null;
        normal_side: string;
        debit_minor: bigint;
        credit_minor: bigint;
      }[]
    >`
      SELECT a.code, a.owner_type::text, a.owner_id::text, a.normal_side::text,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.id IS NOT NULL), 0)::bigint AS debit_minor,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.id IS NOT NULL), 0)::bigint AS credit_minor
      FROM ledger_accounts a
      LEFT JOIN ledger_entries e ON e.account_id = a.id
      LEFT JOIN ledger_transactions t ON t.id = e.transaction_id AND t.occurred_at <= ${asOf}
      WHERE a.market_id = ${marketId}::uuid AND a.currency = ${currency}
      GROUP BY a.id ORDER BY a.code, a.owner_type, a.owner_id`;
    const accounts = rows.map((row) => {
      const def = catalogueAccount(row.code);
      const balanceMinor =
        row.normal_side === 'DEBIT'
          ? row.debit_minor - row.credit_minor
          : row.credit_minor - row.debit_minor;
      return {
        code: row.code,
        ownerType: row.owner_type,
        ownerId: row.owner_id,
        nameEn: def?.nameEn ?? row.code,
        nameAr: def?.nameAr ?? row.code,
        type: def?.type ?? null,
        normalSide: row.normal_side,
        debitMinor: row.debit_minor.toString(),
        creditMinor: row.credit_minor.toString(),
        balanceMinor: balanceMinor.toString(),
      };
    });
    const totals = trialBalanceTotals(
      rows.map((r) => ({ debitMinor: r.debit_minor, creditMinor: r.credit_minor })),
    );
    return {
      marketId,
      currency,
      asOf: asOf.toISOString(),
      accounts,
      totalDebitMinor: totals.debitMinor.toString(),
      totalCreditMinor: totals.creditMinor.toString(),
      balanced: totals.balanced,
    };
  }

  async *generalLedgerCsv(
    marketId: string,
    currency: string,
    from: Date,
    to: Date,
  ): AsyncGenerator<string> {
    const exponent = await this.market(marketId, currency);
    yield csvRow([
      'transaction_id',
      'posted_at',
      'source_type',
      'source_id',
      'account_code',
      'debit',
      'credit',
      'memo',
    ]);
    let cursor: string | undefined;
    while (true) {
      const entries = await this.ledgerEntries({ marketId, currency, from, to }, cursor, 500);
      if (entries.length === 0) break;
      for (const entry of entries) {
        const amount = formatMinor(entry.amountMinor, exponent);
        yield csvRow([
          entry.transaction.id,
          entry.transaction.occurredAt.toISOString(),
          entry.transaction.sourceType,
          entry.transaction.sourceId,
          entry.account.code,
          entry.direction === 'DEBIT' ? amount : '',
          entry.direction === 'CREDIT' ? amount : '',
          entry.transaction.description ?? '',
        ]);
      }
      cursor = entries.at(-1)?.id;
    }
  }

  /** Entries of a market in the order they were written; `to` is exclusive. */
  ledgerEntries(
    scope: { marketId: string; currency: string; from: Date; to: Date },
    after: string | undefined,
    take: number,
  ) {
    return this.prisma.ledgerEntry.findMany({
      where: {
        currency: scope.currency,
        account: { marketId: scope.marketId },
        transaction: { occurredAt: { gte: scope.from, lt: scope.to } },
      },
      orderBy: { id: 'asc' },
      take,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      include: {
        account: { select: { code: true, ownerType: true, ownerId: true } },
        transaction: {
          select: {
            id: true,
            kind: true,
            occurredAt: true,
            sourceType: true,
            sourceId: true,
            description: true,
          },
        },
      },
    });
  }

  catalogue() {
    return ACCOUNT_CATALOGUE;
  }
}
