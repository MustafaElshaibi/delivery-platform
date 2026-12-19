import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';
import { LedgerService } from '../../ledger/ledger.public.js';
import { openPayoutCase } from './payout-cases.js';
import { PAYOUT_EVENTS, PayoutService, type PayoutStep } from './payout.service.js';
import { type Actor, assertPayoutsEnabled, fourEyesRequired } from './settlement-actor.js';
import type { AppEnv } from '../../../config/env.js';
import { Inject } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';

const wrongState = (message: string) => new DomainError('CONFLICT', 'PAYOUT_STATE', message);

function evidenceText(value: string): string {
  const text = value.trim();
  if (text.length < 3 || text.length > 200) {
    throw new DomainError('INVALID_INPUT', 'PAYOUT_EVIDENCE_REQUIRED', 'A reference is required.', [
      { field: 'evidenceReference', issue: '3–200 characters' },
    ]);
  }
  return text;
}

/**
 * A bank return after a payout succeeded (D-036, settlement-lifecycle §5.1 and X10): proposed with
 * evidence, approved by a different person, and then `SUCCEEDED → RETURNED` with the original
 * posting reversed. The counters do not move: the statement stays as it was, the reversal entry
 * stays unclaimed, and the next statement takes it as a period line, so the amount is due again.
 */
@Injectable()
export class PayoutReturnService {
  constructor(
    private readonly payouts: PayoutService,
    private readonly ledger: LedgerService,
    private readonly files: FileQueries,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Records the bank's return evidence for a succeeded payout. A provider report may have opened the case. */
  async propose(
    tx: TransactionClient,
    input: PayoutStep & { evidenceReference: string; evidenceFileId?: string },
    actor: Actor,
    now: Date = new Date(),
  ): Promise<void> {
    const evidenceReference = evidenceText(input.evidenceReference);
    const payout = await this.payouts.locked(tx, input.payoutId);
    if (payout.status !== 'SUCCEEDED') {
      throw wrongState('Only a payout that succeeded can be returned.');
    }
    this.payouts.assertVersion(payout, input);
    if (
      input.evidenceFileId &&
      !(await this.files.isAttachable('PAYOUT_EVIDENCE', input.evidenceFileId, actor.userId))
    ) {
      throw new DomainError(
        'RULE_VIOLATION',
        'EVIDENCE_NOT_ATTACHABLE',
        'Attach a finished evidence file that you uploaded.',
        [{ field: 'evidenceFileId', issue: 'a READY PAYOUT_EVIDENCE upload of yours' }],
      );
    }
    const existing = await tx.settlementPayoutCase.findFirst({
      where: { payoutId: payout.id, kind: 'RETURN_REPORTED', status: 'OPEN' },
    });
    if (existing?.proposedBy) {
      throw new DomainError('CONFLICT', 'PAYOUT_PROPOSAL_EXISTS', 'A return is proposed already.');
    }
    if (existing) {
      await tx.settlementPayoutCase.update({
        where: { id: existing.id },
        data: {
          proposedBy: actor.userId,
          proposedAt: now,
          evidenceReference,
          evidenceFileId: input.evidenceFileId,
        },
      });
    } else {
      await openPayoutCase(tx, {
        payoutId: payout.id,
        kind: 'RETURN_REPORTED',
        proposedBy: actor.userId,
        proposedAt: now,
        evidenceReference,
      });
      if (input.evidenceFileId) {
        await tx.settlementPayoutCase.updateMany({
          where: { payoutId: payout.id, kind: 'RETURN_REPORTED', status: 'OPEN' },
          data: { evidenceFileId: input.evidenceFileId },
        });
      }
    }
    await this.payouts.record(tx, actor, payout.id, 'settlement.payout_return_proposed');
  }

  /** A different person approves: reverses N12/N13 and marks the payout RETURNED. */
  async approve(
    tx: TransactionClient,
    input: PayoutStep,
    actor: Actor,
    now: Date = new Date(),
  ): Promise<void> {
    assertPayoutsEnabled(this.env);
    const payout = await this.payouts.locked(tx, input.payoutId);
    if (payout.status !== 'SUCCEEDED' || !payout.ledgerTransactionId) {
      throw wrongState('Only a payout that succeeded can be returned.');
    }
    this.payouts.assertVersion(payout, input);
    const proposal = await tx.settlementPayoutCase.findFirst({
      where: { payoutId: payout.id, kind: 'RETURN_REPORTED', status: 'OPEN' },
    });
    if (!proposal?.proposedBy || !proposal.evidenceReference) {
      throw new DomainError(
        'NOT_FOUND',
        'PAYOUT_PROPOSAL_NOT_FOUND',
        'There is no proposed return.',
      );
    }
    if (proposal.proposedBy === actor.userId) {
      throw fourEyesRequired('A different person must approve this return.');
    }
    const reversal = await this.ledger.reverse(tx, {
      transactionId: payout.ledgerTransactionId,
      reason: `Payout ${payout.id} returned by the bank`,
    });
    await tx.settlementPayoutCase.update({
      where: { id: proposal.id },
      data: {
        approvedBy: actor.userId,
        status: 'RESOLVED',
        resolution: 'RETURNED',
        resolvedAt: now,
        leaseUntil: null,
        leaseToken: null,
      },
    });
    await this.payouts.move(tx, payout.id, {
      status: 'RETURNED',
      returnedAt: now,
      returnProposedBy: proposal.proposedBy,
      returnApprovedBy: actor.userId,
      returnEvidenceReference: proposal.evidenceReference,
      returnEvidenceFileId: proposal.evidenceFileId ?? undefined,
      returnLedgerTransactionId: reversal.transactionId,
    });
    await this.payouts.event(tx, PAYOUT_EVENTS.RETURNED, payout.id);
    await this.payouts.record(tx, actor, payout.id, 'settlement.payout_returned', {
      reversalTransactionId: reversal.transactionId,
    });
  }
}
