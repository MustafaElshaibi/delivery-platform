import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { FEE_FOLLOWUP_LEASE_SECONDS, feeFollowUpExhausted } from '../domain/capture-fee.js';
import { nextCheckDelaySeconds } from '../domain/reconciliation.js';
import { errorClass } from '../domain/webhook-event.js';
import { OnlinePaymentsService } from './online-payments.service.js';
import { openCase } from './payment-records.js';
import { PaymentRegistryService } from './payment-registry.service.js';
import { ProviderFeeService } from './provider-fee.service.js';
import { RefundsService } from './refunds.service.js';

interface ClaimedFee {
  id: string;
  marketId: string;
  providerKey: string;
  providerPaymentRef: string | null;
  providerSessionRef: string | null;
  feeRecorded: boolean;
}

/**
 * Reads the provider again for the fee of an applied capture (docs/payment-lifecycle.md §4.7). The
 * provider events carry no fee and a CAPTURED attempt is terminal, so nothing else reads it.
 *
 * One attempt is claimed at a time (`SKIP LOCKED`); the claim pushes its next read into the future,
 * which is the lease. The read happens with no transaction open, only through the adapter of the
 * attempt's own provider (whose stored credentials are used even when the config is disabled), and
 * its answer goes through `applyProviderObservation` like any other. A failed or uncertain read
 * changes nothing. After a bounded number of reads, or days, one `FEE_NOT_REPORTED` case is opened.
 */
@Injectable()
export class CaptureFeeFollowUpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly online: OnlinePaymentsService,
    private readonly refunds: RefundsService,
    private readonly fees: ProviderFeeService,
    private readonly registry: PaymentRegistryService,
    private readonly policies: PolicyResolver,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CaptureFeeFollowUpService.name);
  }

  /** The outbox trigger: the one attempt, if it still needs a read and is due. */
  async run(attemptId: string): Promise<boolean> {
    const claim = await this.claim(attemptId);
    if (!claim) return false;
    await this.process(claim);
    return true;
  }

  /** The sweep: every due attempt, including captures made before this existed. */
  async sweep(limit = 50): Promise<number> {
    let handled = 0;
    while (handled < limit) {
      const claim = await this.claim(null);
      if (!claim) break;
      try {
        await this.process(claim);
      } catch (error) {
        // The lease passes and the attempt is picked up again.
        this.logger.error(
          { attemptId: claim.id, errorClass: errorClass(error) },
          'Capture fee follow-up failed',
        );
      }
      handled += 1;
    }
    return handled;
  }

  /**
   * CAPTURED attempts whose capture is in the books (PRIMARY, or unapplied with P10 or P11a) and that have
   * no fee recorded. Also an unapplied capture whose fee was recorded before P2 was posted for
   * unapplied money: it needs the posting only, no provider read.
   */
  private async claim(attemptId: string | null): Promise<ClaimedFee | null> {
    const keys = this.registry.feeReportingKeys();
    const rows = await this.prisma.$queryRaw<ClaimedFee[]>`
      WITH picked AS (
        SELECT a.id FROM payment_attempts a
         WHERE a.status = 'CAPTURED' AND a.fee_followup_ended_at IS NULL
           AND (a.fee_next_check_at IS NULL OR a.fee_next_check_at <= now())
           AND (${attemptId}::uuid IS NULL OR a.id = ${attemptId}::uuid)
           AND ((a.capture_role = 'PRIMARY' AND a.fee_minor IS NULL)
             OR (a.capture_role = 'UNAPPLIED' AND (a.fee_minor IS NULL OR a.fee_minor > 0)
                 AND EXISTS (SELECT 1 FROM refunds r
                              WHERE r.trigger_key = 'unapplied:' || a.id::text
                                AND r.liability IN
                                    ('UNAPPLIED_IDENTIFIED', 'UNAPPLIED_RECEIPT'))))
           AND (a.fee_minor IS NOT NULL
             OR (a.provider_key = ANY(${keys}::text[]) AND a.provider_payment_ref IS NOT NULL))
         ORDER BY a.fee_next_check_at NULLS FIRST, a.created_at
         LIMIT 1
           FOR UPDATE SKIP LOCKED)
      UPDATE payment_attempts u
         SET fee_next_check_at =
               now() + make_interval(secs => ${FEE_FOLLOWUP_LEASE_SECONDS}::double precision),
             fee_followup_started_at = COALESCE(u.fee_followup_started_at, now()),
             fee_check_count = u.fee_check_count + 1
        FROM picked
       WHERE u.id = picked.id
      RETURNING u.id::text AS id, u.market_id::text AS "marketId", u.provider_key AS "providerKey",
                u.provider_payment_ref AS "providerPaymentRef",
                u.provider_session_ref AS "providerSessionRef",
                (u.fee_minor IS NOT NULL) AS "feeRecorded"`;
    return rows[0] ?? null;
  }

  private async process(claim: ClaimedFee): Promise<void> {
    if (claim.feeRecorded) {
      await this.prisma.$transaction(async (tx) => {
        const { attempt } = await this.refunds.lockChainForAttempt(tx, claim.id);
        await this.fees.postIfBooked(tx, attempt);
      });
      return;
    }
    try {
      await this.read(claim);
    } catch (error) {
      this.logger.warn(
        { attemptId: claim.id, errorClass: errorClass(error) },
        'Capture fee read failed',
      );
    }
    await this.settle(claim);
  }

  private async read(claim: ClaimedFee): Promise<void> {
    const adapter = this.registry.adapterFor(claim.providerKey);
    if (!adapter?.capabilities.reportsFee) return;
    const outcome = await adapter.status({
      providerPaymentId: claim.providerPaymentRef ?? '',
      ...(claim.providerSessionRef ? { providerSessionRef: claim.providerSessionRef } : {}),
    });
    const observation = this.online.observationFrom(outcome, 'SYNC');
    if (!observation) return;
    await this.prisma.$transaction((tx) =>
      this.online.applyProviderObservation(tx, claim.id, observation),
    );
  }

  /** Still no fee: wait longer, or stop and tell a person. */
  private async settle(claim: ClaimedFee): Promise<void> {
    const settings = await this.policies.require('payments.reconciliation', {
      marketId: claim.marketId,
    });
    await this.prisma.$transaction(async (tx) => {
      const { attempt } = await this.refunds.lockChainForAttempt(tx, claim.id);
      if (attempt.feeMinor !== null || attempt.feeFollowupEndedAt) return;
      const rows = await tx.$queryRaw<{ now: Date; age: number }[]>`
        SELECT now() AS now,
               EXTRACT(EPOCH FROM now() - fee_followup_started_at)::float8 AS age
          FROM payment_attempts WHERE id = ${claim.id}::uuid`;
      const { now, age } = rows[0]!;
      if (!feeFollowUpExhausted(attempt.feeCheckCount, age)) {
        const delay = nextCheckDelaySeconds(attempt.feeCheckCount, settings, Math.random());
        await tx.paymentAttempt.update({
          where: { id: claim.id },
          data: { feeNextCheckAt: new Date(now.getTime() + delay * 1000) },
        });
        return;
      }
      await this.fees.endFollowUp(tx, claim.id);
      await openCase(tx, {
        kind: 'FEE_NOT_REPORTED',
        attemptId: attempt.id,
        paymentId: attempt.paymentId,
        providerConfigId: attempt.providerConfigId,
        status: 'OPEN',
        evidence: {
          type: 'FEE_NOT_REPORTED',
          ref: attempt.providerPaymentRef,
          reason: `READS:${attempt.feeCheckCount}`,
        },
      });
    });
  }
}
