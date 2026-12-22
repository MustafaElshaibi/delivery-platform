import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { PostingService, type PostingResult } from '../../ledger/ledger.public.js';
import { additionRuleKey, compensationRuleKey } from '../../ledger/ledger.public.js';

/** What a posting needs from an approved courier pay addition. */
export interface AdditionAccrual {
  id: string;
  courierId: string;
  marketId: string;
  currency: string;
  kind: string;
  amountMinor: bigint;
}

/** What a posting needs from an approved compensation proposal. */
export interface CompensationAccrual {
  id: string;
  beneficiary: 'COURIER' | 'MERCHANT';
  beneficiaryId: string;
  marketId: string;
  currency: string;
  amountMinor: bigint;
}

/**
 * Posts the accrual of an approved courier pay addition (N7) or compensation (N8) through the
 * ledger's PostingService (T-SETTLEMENT-002 R3, D-040). It runs in the caller's transaction, so the
 * approval and its posting commit or roll back together. The ledger's permanent key (source type,
 * source id, kind) makes a second call for one row a replay, never a second posting.
 */
@Injectable()
export class AccrualPostingService {
  constructor(private readonly posting: PostingService) {}

  /** The additions already in the ledger (and so possibly in a settlement statement). */
  postedAdditions(tx: TransactionClient, ids: readonly string[]): Promise<Set<string>> {
    return this.posting.postedSources(tx, 'courier_pay_addition', 'courier.addition_accrued', ids);
  }

  postAddition(
    tx: TransactionClient,
    row: AdditionAccrual,
    metadata?: Record<string, string | number | boolean | null>,
  ): Promise<PostingResult | null> {
    return this.posting.record(tx, {
      rule: additionRuleKey(row.kind),
      sourceId: row.id,
      marketId: row.marketId,
      currency: row.currency,
      input: { courierId: row.courierId, amountMinor: row.amountMinor },
      description: `Courier pay addition ${row.kind}`,
      metadata,
    });
  }

  postCompensation(
    tx: TransactionClient,
    row: CompensationAccrual,
    metadata?: Record<string, string | number | boolean | null>,
  ): Promise<PostingResult | null> {
    return this.posting.record(tx, {
      rule: compensationRuleKey(row.beneficiary),
      sourceId: row.id,
      marketId: row.marketId,
      currency: row.currency,
      input: { beneficiaryId: row.beneficiaryId, amountMinor: row.amountMinor },
      description: `Compensation (${row.beneficiary.toLowerCase()})`,
      metadata,
    });
  }
}
