import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { OutgoingMoneyGate } from '../../outgoing-money/outgoing-money.public.js';
import { automaticReasonForClose, REFUND_REQUESTED_EVENT } from '../domain/refunds.js';
import { errorClass } from '../domain/webhook-event.js';
import { resolveCases } from './payment-records.js';
import { RefundRequestsService } from './refund-requests.service.js';
import { RefundsService } from './refunds.service.js';

/** A REQUESTED refund whose `refund.requested` was never acted on is queued again after this long. */
const REDISPATCH_AFTER_SECONDS = 120;

/**
 * The migration-safe path from S1 to real refunds (docs/payment-lifecycle.md §10 S1): idempotent
 * conversion of what S1 only recorded. Safe to run repeatedly, concurrently and at any time:
 * every refund has a unique trigger key and every posting a permanent ledger key.
 *   1. UNAPPLIED captures that have no automatic refund yet get P10 or P11a and their refund.
 *   2. Open `REFUND_PENDING_S4` cases (an order closed after capture) get their `order-closed` refund.
 *   3. REQUESTED refunds nobody has started are queued again; stale proposals expire.
 */
@Injectable()
export class RefundBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundsService,
    private readonly requests: RefundRequestsService,
    private readonly outbox: OutboxWriter,
    private readonly gate: OutgoingMoneyGate,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RefundBackfillService.name);
  }

  async run(
    limit = 100,
  ): Promise<{ unapplied: number; closed: number; requeued: number; expired: number }> {
    return {
      unapplied: await this.unappliedCaptures(limit),
      closed: await this.closedOrders(limit),
      requeued: await this.requeueStale(limit),
      expired: await this.requests.expireProposals(limit),
    };
  }

  /** Returns how many refunds were created. */
  async unappliedCaptures(limit = 100): Promise<number> {
    const due = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT a.id::text AS id FROM payment_attempts a
       WHERE a.capture_role = 'UNAPPLIED' AND a.captured_minor > 0
         AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.trigger_key = 'unapplied:' || a.id::text)
         -- Money in another currency cannot be booked or refunded (D-004). The attempt row holds
         -- only the amount, so the case evidence written at capture is what says so.
         AND NOT EXISTS (SELECT 1 FROM payment_reconciliation_cases c
                          WHERE c.subject_type = 'ATTEMPT' AND c.subject_id = a.id
                            AND c.evidence @> '[{"type":"UNAPPLIED_FOREIGN_CURRENCY"}]'::jsonb)
       ORDER BY a.created_at LIMIT ${limit}`;
    let created = 0;
    for (const { id } of due) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const chain = await this.refunds.lockChainForAttempt(tx, id);
          if (chain.attempt.captureRole !== 'UNAPPLIED') return false;
          // The attempt row does not record whether the identity checks passed: the transition
          // written when it was captured does (`UNAPPLIED_<reason>`).
          const t = await tx.paymentTransition.findFirst({
            where: { subjectType: 'ATTEMPT', subjectId: id, toStatus: 'CAPTURED' },
            orderBy: { createdAt: 'desc' },
          });
          const identified = !!t && /^UNAPPLIED_(LATE_CAPTURE|SECOND_CAPTURE)$/.test(t.reasonCode);
          await this.refunds.refundUnapplied(tx, chain, { identified });
          return true;
        });
        if (done) created += 1;
      } catch (error) {
        this.logger.warn(
          { attemptId: id, errorClass: errorClass(error) },
          'Unapplied refund backfill failed',
        );
      }
    }
    return created;
  }

  /** Returns how many refunds were created for orders S1 closed without refunding. */
  async closedOrders(limit = 100): Promise<number> {
    const cases = await this.prisma.paymentReconciliationCase.findMany({
      where: { kind: 'REFUND_PENDING_S4', status: { not: 'RESOLVED' } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    let created = 0;
    for (const c of cases) {
      try {
        const done = await this.prisma.$transaction(async (tx) => {
          const chain = await this.refunds.lockChainForAttempt(tx, c.subjectId);
          const { order, payment, attempt } = chain;
          if (!['REJECTED', 'EXPIRED', 'CANCELLED'].includes(order.status)) return false;
          if (payment.primaryAttemptId !== attempt.id) return false;
          const evidence = Array.isArray(c.evidence)
            ? (c.evidence[0] as { reason?: string } | undefined)
            : undefined;
          const reasonCode = evidence?.reason?.split(':')[0] ?? null;
          const reason = automaticReasonForClose(order.status, reasonCode);
          if (reason === 'FULFILMENT_FAILED') return false;
          const reserveFree = attempt.capturedMinor - attempt.refundReservedMinor;
          const unbooked = await this.refunds.openPrepaymentMinor(tx, attempt);
          const left = reserveFree < unbooked ? reserveFree : unbooked;
          if (left > 0n) {
            const r = await this.refunds.createRefund(tx, chain, {
              amountMinor: left,
              origin: 'AUTOMATIC',
              reasonCode: reason,
              liability: 'PREPAYMENT',
              triggerKey: `order-closed:${payment.orderId}`,
              actor: { type: 'SYSTEM' },
              source: 'SYSTEM',
            });
            await resolveCases(tx, {
              subjectType: 'ATTEMPT',
              subjectId: attempt.id,
              kinds: ['REFUND_PENDING_S4'],
              resolution: 'REFUNDED',
            });
            return r.created;
          }
          await resolveCases(tx, {
            subjectType: 'ATTEMPT',
            subjectId: attempt.id,
            kinds: ['REFUND_PENDING_S4'],
            resolution: 'INFORMATIONAL_CLOSED',
          });
          return false;
        });
        if (done) created += 1;
      } catch (error) {
        this.logger.warn(
          { caseId: c.id, errorClass: errorClass(error) },
          'Closed-order refund backfill failed',
        );
      }
    }
    return created;
  }

  async requeueStale(limit = 100): Promise<number> {
    // While held nothing is queued again (no churn); the first sweep after the release does it.
    if ((await this.gate.peek()).causes.length > 0) return 0;
    return this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM refunds
         WHERE status = 'REQUESTED' AND method = 'PROVIDER'
           AND updated_at < now() - make_interval(secs => ${REDISPATCH_AFTER_SECONDS}::double precision)
         ORDER BY updated_at LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      for (const { id } of due) {
        await this.outbox.append(tx, {
          eventType: REFUND_REQUESTED_EVENT,
          aggregateType: 'refund',
          aggregateId: id,
          payload: { refundId: id, requeue: crypto.randomUUID() },
        });
        await tx.$executeRaw`UPDATE refunds SET updated_at = now() WHERE id = ${id}::uuid`;
      }
      return due.length;
    });
  }
}
