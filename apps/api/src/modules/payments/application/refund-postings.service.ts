import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { PostingService } from '../../ledger/ledger.public.js';
import type { DisbursementChannel } from '../domain/cash-refunds.js';
import type { RefundAllocation, RefundLiability } from '../domain/refunds.js';

/** Who bears a claim's refund: the store (and the commission given back), or the platform. */
export type ClaimSplit =
  | { bearer: 'STORE'; merchantDebitMinor: bigint; commissionMinor: bigint }
  | { bearer: 'PLATFORM'; expenseMinor: bigint };

interface Where {
  marketId: string;
  currency: string;
  orderId: string;
  paymentId: string;
}

/**
 * Refund and unapplied-capture postings P4, P5, P9, P10, P11a, P11b through the R1 posting rule
 * registry (docs/payment-lifecycle.md §8), always in the caller's transaction. Idempotent through
 * the ledger's permanent (source_type, source_id, kind) key. Development rules (D-012/D-013).
 * The liability of a refund chain is posted ONCE, by the chain's root refund; a superseding refund
 * posts only its own disbursement. Cash refunds (S7) post their own liability and disbursement.
 */
@Injectable()
export class RefundPostingsService {
  constructor(private readonly posting: PostingService) {}

  /** P4/P8a (PREPAYMENT), P9 (COMPLETED), P11b (UNAPPLIED_RECEIPT). P10's liability is posted at capture. */
  async liability(
    tx: TransactionClient,
    p: Where & {
      rootRefundId: string;
      liability: RefundLiability;
      customerId: string;
      merchantId: string;
      amountMinor: bigint;
      allocation?: RefundAllocation | undefined;
    },
  ): Promise<void> {
    if (p.liability === 'UNAPPLIED_IDENTIFIED') return; // P10 was posted when the capture was recorded
    const metadata = { orderId: p.orderId, paymentId: p.paymentId };
    let rule: string;
    let input: Record<string, unknown>;
    if (p.liability === 'PREPAYMENT') {
      rule = 'refund.liability.prepayment';
      input = { customerId: p.customerId, amountMinor: p.amountMinor };
    } else if (p.liability === 'UNAPPLIED_RECEIPT') {
      rule = 'refund.liability.unapplied_receipt';
      input = { customerId: p.customerId, amountMinor: p.amountMinor };
    } else {
      if (!p.allocation) throw new Error("P9 needs the approver's allocation");
      rule = 'refund.liability.completed';
      input = {
        customerId: p.customerId,
        merchantId: p.merchantId,
        refundMinor: p.amountMinor,
        ...p.allocation,
      };
    }
    await this.posting.record(tx, {
      rule,
      sourceId: p.rootRefundId,
      marketId: p.marketId,
      currency: p.currency,
      input,
      description: 'Online refund liability',
      metadata,
    });
  }

  /** P5: the provider confirmed this refund. */
  async disbursed(
    tx: TransactionClient,
    p: Where & { refundId: string; customerId: string; amountMinor: bigint },
  ): Promise<void> {
    await this.posting.record(tx, {
      rule: 'refund.disbursed',
      sourceId: p.refundId,
      marketId: p.marketId,
      currency: p.currency,
      input: { customerId: p.customerId, amountMinor: p.amountMinor },
      description: 'Online refund paid back',
      metadata: { orderId: p.orderId, paymentId: p.paymentId },
    });
  }

  /** S7: the kept overpayment leaves suspense and is owed to the customer. */
  async cashLiability(
    tx: TransactionClient,
    p: Where & { rootRefundId: string; customerId: string; amountMinor: bigint },
  ): Promise<void> {
    await this.posting.record(tx, {
      rule: 'refund.liability.cash_overpayment',
      sourceId: p.rootRefundId,
      marketId: p.marketId,
      currency: p.currency,
      input: { customerId: p.customerId, amountMinor: p.amountMinor },
      description: 'Cash overpayment refund liability',
      metadata: { orderId: p.orderId, paymentId: p.paymentId },
    });
  }

  /** A decided claim for a wrong or missing item (T-PAYMENT-009, D-173i, D-173j). */
  async claimLiability(
    tx: TransactionClient,
    p: Where & {
      rootRefundId: string;
      customerId: string;
      merchantId: string;
      claimId: string;
      split: ClaimSplit;
    },
  ): Promise<void> {
    const store = p.split.bearer === 'STORE';
    await this.posting.record(tx, {
      rule: store ? 'refund.liability.item_claim_store' : 'refund.liability.item_claim_platform',
      sourceId: p.rootRefundId,
      marketId: p.marketId,
      currency: p.currency,
      input:
        p.split.bearer === 'STORE'
          ? {
              customerId: p.customerId,
              merchantId: p.merchantId,
              merchantDebitMinor: p.split.merchantDebitMinor,
              commissionMinor: p.split.commissionMinor,
            }
          : { customerId: p.customerId, amountMinor: p.split.expenseMinor },
      description: 'Wrong or missing item refund liability',
      metadata: { orderId: p.orderId, paymentId: p.paymentId, claimId: p.claimId },
    });
  }

  /** S7: a second person confirmed the handover or transfer. */
  async cashDisbursed(
    tx: TransactionClient,
    p: Where & {
      refundId: string;
      customerId: string;
      amountMinor: bigint;
      channel: DisbursementChannel;
      roundingMinor: bigint;
    },
  ): Promise<void> {
    await this.posting.record(tx, {
      rule: 'refund.disbursed.cash',
      sourceId: p.refundId,
      marketId: p.marketId,
      currency: p.currency,
      input: {
        customerId: p.customerId,
        amountMinor: p.amountMinor,
        channel: p.channel,
        roundingMinor: p.roundingMinor,
      },
      description: 'Cash refund paid back',
      metadata: { orderId: p.orderId, paymentId: p.paymentId },
    });
  }

  /** P10 (identified) or P11a (unidentified or mismatched): money the order never owned. */
  async unappliedCapture(
    tx: TransactionClient,
    p: Where & {
      attemptId: string;
      identified: boolean;
      customerId: string;
      amountMinor: bigint;
    },
  ): Promise<void> {
    await this.posting.record(tx, {
      rule: p.identified ? 'online.unapplied_capture' : 'online.unapplied_receipt',
      sourceId: p.attemptId,
      marketId: p.marketId,
      currency: p.currency,
      input: p.identified
        ? { customerId: p.customerId, amountMinor: p.amountMinor }
        : { amountMinor: p.amountMinor },
      description: p.identified ? 'Unapplied online capture' : 'Unapplied provider receipt',
      metadata: { orderId: p.orderId, paymentId: p.paymentId, attemptId: p.attemptId },
    });
  }
}
