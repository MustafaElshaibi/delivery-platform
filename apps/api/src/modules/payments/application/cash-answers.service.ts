import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  CAPPED_PAGE_SIZE,
  Paged,
  pageOfRows,
  unknownCursor,
} from '../../../platform/http/paging.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import {
  AccountQueries,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import {
  type CashAnswerKind,
  checkCashAnswer,
  needsReview,
  REVIEWABLE_ANSWERS,
} from '../domain/cash-answer.js';

/** What the customer sees of the cash on one delivered cash order. Amounts are minor units. */
export interface CashCheckView {
  dueMinor: string;
  recordedMinor: string;
  /** recorded − due: positive is more than the total. */
  differenceMinor: string;
  answer: CashAnswerKind | null;
  customerAmountMinor: string | null;
  tipAmountMinor: string | null;
  answeredAt: Date | null;
  canAnswer: boolean;
  /** TIP may be answered: more than due was recorded and no refund of it is reserved or paid. */
  canTip: boolean;
  answerBy: Date;
}

export interface CashAnswerRow {
  id: string;
  orderId: string;
  marketId: string;
  currency: string;
  answer: CashAnswerKind;
  dueMinor: string;
  recordedMinor: string;
  customerAmountMinor: string | null;
  tipAmountMinor: string | null;
  answeredAt: Date;
  courierId: string;
  courierName: string;
  custody: 'PLATFORM' | 'MERCHANT';
  needsReview: boolean;
  reviewedAt: Date | null;
  reviewedByName: string | null;
  reviewNote: string | null;
}

const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);

/**
 * The extra cash is being given back: the payment holds or has paid a refund that is not a claim's.
 * A refund of a wrong or missing item (T-PAYMENT-009) is other money and does not count.
 */
const refunded = async (
  db: TransactionClient,
  p: { id: string; refundReservedMinor: bigint; refundedMinor: bigint },
): Promise<boolean> => {
  const held = p.refundReservedMinor + p.refundedMinor;
  if (held === 0n) return false;
  const claims = await db.refund.aggregate({
    where: { paymentId: p.id, liability: 'ITEM_CLAIM', status: { not: 'FAILED' } },
    _sum: { amountMinor: true },
  });
  return held > (claims._sum.amountMinor ?? 0n);
};

const include = {
  payment: { select: { collectedBy: true, cashCustody: true } },
  review: true,
} as const;

/**
 * The customer's answer about the recorded cash (T-PAY-CASH-005, D-074g) and Finance's look at
 * the ones that disagree. Owns customer_cash_answers and their reviews. Nothing here posts to the
 * ledger or changes a payment.
 */
@Injectable()
export class CashAnswerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly audit: AuditLogService,
    private readonly accounts: AccountQueries,
  ) {}

  /** Null unless the order's cash was collected (online, voided, not yet delivered). */
  async view(db: TransactionClient, orderId: string): Promise<CashCheckView | null> {
    const found = await this.collected(db, orderId);
    if (!found) return null;
    const { payment, answerBy, now } = found;
    const answer = await db.customerCashAnswer.findUnique({ where: { paymentId: payment.id } });
    const due = payment.expectedMinor;
    const recorded = payment.collectedMinor!;
    return {
      dueMinor: due.toString(),
      recordedMinor: recorded.toString(),
      differenceMinor: (recorded - due).toString(),
      answer: answer?.answer ?? null,
      customerAmountMinor: answer?.customerAmountMinor?.toString() ?? null,
      tipAmountMinor: answer?.tipAmountMinor?.toString() ?? null,
      answeredAt: answer?.createdAt ?? null,
      canAnswer: !answer && now <= answerBy,
      canTip: !answer && now <= answerBy && recorded > due && !(await refunded(db, payment)),
      answerBy,
    };
  }

  /**
   * One answer, never changed. The caller has checked that the order is this customer's and holds
   * the order lock. `seenRecordedMinor` is the recorded amount the customer's screen showed.
   * Lock order: order → payment, as the cash refunds take them, so a TIP and a refund of the same
   * money cannot both pass.
   */
  async answer(
    tx: TransactionClient,
    input: {
      orderId: string;
      customerId: string;
      answer: CashAnswerKind;
      seenRecordedMinor: bigint;
      customerAmountMinor: bigint | null;
    },
  ): Promise<void> {
    await tx.$queryRaw`
      SELECT id FROM payments
       WHERE order_id = ${input.orderId}::uuid AND method = 'CASH' FOR UPDATE`;
    const found = await this.collected(tx, input.orderId);
    if (!found) {
      throw conflict(
        'CASH_ANSWER_NOT_AVAILABLE',
        'There is no recorded cash to answer about for this order.',
      );
    }
    const { payment, answerBy, now } = found;
    if ((await tx.customerCashAnswer.count({ where: { paymentId: payment.id } })) > 0) {
      throw conflict('CASH_ALREADY_ANSWERED', 'You already answered about this payment.');
    }
    if (now > answerBy) {
      throw conflict('CASH_ANSWER_CLOSED', 'The time to answer about this payment has passed.');
    }
    if (input.seenRecordedMinor !== payment.collectedMinor) {
      throw conflict(
        'CASH_ANSWER_AMOUNT_CHANGED',
        'The recorded amount is not the one you saw. Check it and answer again.',
      );
    }
    if (input.answer === 'TIP' && (await refunded(tx, payment))) {
      throw conflict(
        'CASH_ANSWER_TIP_REFUNDED',
        'This money is being returned to you, so it cannot also be a tip.',
      );
    }
    const checked = checkCashAnswer({
      answer: input.answer,
      dueMinor: payment.expectedMinor,
      recordedMinor: payment.collectedMinor!,
      customerAmountMinor: input.customerAmountMinor,
    });
    await tx.customerCashAnswer.create({
      data: {
        paymentId: payment.id,
        orderId: input.orderId,
        customerId: input.customerId,
        marketId: payment.marketId,
        currency: payment.currency,
        dueMinor: payment.expectedMinor,
        recordedMinor: payment.collectedMinor!,
        ...checked,
      },
    });
  }

  /**
   * Finance's list, newest first. `reviewed: false` means "waiting for a look": only answers
   * that disagree (WRONG, NOT_TIP) and have no review yet.
   */
  async list(filter: {
    marketId: string;
    answer?: CashAnswerKind;
    reviewed?: boolean;
    cursor?: string;
    limit?: number;
  }): Promise<Paged<CashAnswerRow>> {
    const { marketId, answer, reviewed, cursor, limit = CAPPED_PAGE_SIZE } = filter;
    const after = cursor
      ? await this.prisma.customerCashAnswer.findFirst({
          where: { id: cursor, marketId },
          select: { id: true, createdAt: true },
        })
      : null;
    if (cursor && !after) throw unknownCursor();
    const rows = await this.prisma.customerCashAnswer.findMany({
      where: {
        marketId,
        AND: [
          answer ? { answer } : {},
          reviewed === undefined
            ? {}
            : reviewed
              ? { review: { isNot: null } }
              : { review: { is: null }, answer: { in: [...REVIEWABLE_ANSWERS] } },
          after
            ? {
                OR: [
                  { createdAt: { lt: after.createdAt } },
                  { createdAt: after.createdAt, id: { lt: after.id } },
                ],
              }
            : {},
        ],
      },
      include,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = pageOfRows(rows, limit, (r) => r);
    return new Paged(await this.rows(page.items), page.nextCursor);
  }

  /** Once per answer, by id: a second reviewer gets 409. Audited. Changes no money. */
  async review(
    id: string,
    note: string,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<CashAnswerRow> {
    const text = note.trim();
    if (text.length < 3 || text.length > 500) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Some fields are not valid.', [
        { field: 'note', issue: '3 to 500 characters' },
      ]);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cash-answer-review:${id}`}))`;
      const found = await tx.customerCashAnswer.findUnique({ where: { id }, include });
      if (!found) {
        throw new DomainError('NOT_FOUND', 'CASH_ANSWER_NOT_FOUND', 'This answer does not exist.');
      }
      if (!needsReview(found.answer)) {
        throw new DomainError(
          'RULE_VIOLATION',
          'CASH_ANSWER_NEEDS_NO_REVIEW',
          'This answer agrees with what was recorded.',
        );
      }
      if (found.review) {
        throw conflict('CASH_ANSWER_ALREADY_REVIEWED', 'Someone already reviewed this answer.');
      }
      const review = await tx.customerCashAnswerReview.create({
        data: { answerId: id, reviewedBy: actor.principal.userId, note: text },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: actor.principal.userId,
          action: 'cash.customer_answer_reviewed',
          resourceType: 'customer_cash_answer',
          resourceId: id,
          requestId: actor.ctx.requestId ?? null,
          metadata: {
            orderId: found.orderId,
            marketId: found.marketId,
            answer: found.answer,
            note: text,
          },
        },
        tx,
      );
      return { ...found, review };
    });
    return (await this.rows([row]))[0]!;
  }

  private async rows(
    rows: {
      id: string;
      orderId: string;
      marketId: string;
      currency: string;
      answer: CashAnswerKind;
      dueMinor: bigint;
      recordedMinor: bigint;
      customerAmountMinor: bigint | null;
      tipAmountMinor: bigint | null;
      createdAt: Date;
      payment: { collectedBy: string | null; cashCustody: 'PLATFORM' | 'MERCHANT' | null };
      review: { reviewedBy: string; note: string; createdAt: Date } | null;
    }[],
  ): Promise<CashAnswerRow[]> {
    const people = await this.accounts.people(
      rows.flatMap((r) => [r.payment.collectedBy!, ...(r.review ? [r.review.reviewedBy] : [])]),
    );
    return rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      marketId: r.marketId,
      currency: r.currency,
      answer: r.answer,
      dueMinor: r.dueMinor.toString(),
      recordedMinor: r.recordedMinor.toString(),
      customerAmountMinor: r.customerAmountMinor?.toString() ?? null,
      tipAmountMinor: r.tipAmountMinor?.toString() ?? null,
      answeredAt: r.createdAt,
      courierId: r.payment.collectedBy!,
      courierName: people.get(r.payment.collectedBy!)?.displayName ?? '',
      custody: r.payment.cashCustody!,
      needsReview: needsReview(r.answer),
      reviewedAt: r.review?.createdAt ?? null,
      reviewedByName: r.review ? (people.get(r.review.reviewedBy)?.displayName ?? '') : null,
      reviewNote: r.review?.note ?? null,
    }));
  }

  /** The collected cash payment of an order with the end of its answer window (database clock). */
  private async collected(db: TransactionClient, orderId: string) {
    const payment = await db.payment.findFirst({
      where: { orderId, method: 'CASH', status: 'COLLECTED' },
    });
    if (!payment?.collectedAt || payment.collectedMinor === null) return null;
    const { hours } = (await this.policies.get(
      'payments.cash_answer',
      { marketId: payment.marketId },
      db,
    ))!;
    const clock = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return {
      payment,
      answerBy: new Date(payment.collectedAt.getTime() + hours * 3_600_000),
      now: clock[0]!.now,
    };
  }
}
