import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { LedgerService } from './ledger.service.js';

/** One lock per market for money leaving (and being counted in) the office. Always taken last. */
export async function lockOfficeCash(tx: TransactionClient, marketId: string): Promise<void> {
  const key = `office-cash:${marketId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

/** The lock every change of one party's receivable takes (adjustments and cash repayments). */
export async function lockPartyBooks(
  tx: TransactionClient,
  partyType: 'MERCHANT' | 'COURIER',
  partyId: string,
  marketId: string,
): Promise<void> {
  const key = `ledger.adjustment:${partyType}:${partyId}:${marketId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

/**
 * The office cash drawer (T-SETTLEMENT-008): where a market uses the office cash records, no
 * posting, whichever workflow makes it, may take more out of `platform_cash` than is in it, also
 * when two requests arrive together. A market with every flow off behaves as before.
 */
@Injectable()
export class CashDrawer {
  constructor(
    private readonly ledger: LedgerService,
    private readonly policies: PolicyResolver,
  ) {}

  async assertCovers(
    tx: TransactionClient,
    input: { marketId: string; currency: string; amountMinor: bigint },
  ): Promise<void> {
    await lockOfficeCash(tx, input.marketId);
    const policy = await this.policies.get(
      'accounting.office_cash',
      { marketId: input.marketId },
      tx,
    );
    const inUse = Object.values(policy ?? {}).some((v) => v === true);
    if (!inUse) return;
    const held = await this.ledger.balanceOf(
      {
        code: 'platform_cash',
        ownerType: 'PLATFORM',
        ownerId: null,
        marketId: input.marketId,
        currency: input.currency,
      },
      tx,
    );
    if (input.amountMinor > held) {
      throw new DomainError(
        'RULE_VIOLATION',
        'OFFICE_CASH_INSUFFICIENT',
        'The office does not hold that much cash.',
        [{ field: 'amountMinor', issue: `in the office ${held}` }],
      );
    }
  }
}
