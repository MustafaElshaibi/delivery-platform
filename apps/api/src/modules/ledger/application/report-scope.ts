import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/** Every money report is for one market and its single currency; nothing is summed across them. */
export interface ReportScope {
  marketId: string;
  /** Optional: a market has exactly one currency; when given it must match. */
  currency?: string;
}

export interface ResolvedScope {
  marketId: string;
  currency: string;
  exponent: number;
}

export async function resolveReportScope(
  db: TransactionClient,
  input: ReportScope,
): Promise<ResolvedScope> {
  const market = await db.market.findUnique({
    where: { id: input.marketId },
    select: { currencyCode: true, currency: { select: { exponent: true } } },
  });
  if (!market || (input.currency !== undefined && market.currencyCode !== input.currency)) {
    throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market and currency not found.');
  }
  return {
    marketId: input.marketId,
    currency: market.currencyCode,
    exponent: market.currency.exponent,
  };
}
