import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { unknownCursor } from '../../../platform/http/paging.js';
import { receiptNumberText } from '../domain/cash-hand-in.js';
import { openCashOrders, type OpenCashOrder } from './cash-coverage.js';

export type HandInAnswerKind = 'CONFIRMED' | 'DISPUTED';

export interface CoveredOrder {
  paymentId: string;
  orderId: string;
  /** How much of this order's cash the hand-in (or shortage) covers. */
  amountMinor: bigint;
  collectedMinor: bigint;
  deliveredAt: Date;
}

export interface HandInRecord {
  id: string;
  receiptNumber: string;
  courierId: string;
  marketId: string;
  currency: string;
  amountMinor: bigint;
  receivedBy: string;
  note: string | null;
  createdAt: Date;
  /** False for hand-ins from before couriers were asked. */
  answerRequested: boolean;
  orders: CoveredOrder[];
  answer: {
    answer: HandInAnswerKind;
    claimedMinor: bigint | null;
    note: string | null;
    answeredAt: Date;
  } | null;
  review: { reviewedBy: string; note: string; reviewedAt: Date } | null;
}

const WITH_DETAIL = {
  coverage: {
    include: { payment: { select: { orderId: true, collectedMinor: true, collectedAt: true } } },
  },
  answer: true,
  review: true,
} satisfies Prisma.CourierCashHandoverInclude;

type Row = Prisma.CourierCashHandoverGetPayload<{ include: typeof WITH_DETAIL }>;

const notFound = () =>
  new DomainError('NOT_FOUND', 'HAND_IN_NOT_FOUND', 'This hand-in does not exist.');

const coveredOrders = (rows: Row['coverage']): CoveredOrder[] =>
  rows
    .map((c) => ({
      paymentId: c.paymentId,
      orderId: c.payment.orderId,
      amountMinor: c.amountMinor,
      collectedMinor: c.payment.collectedMinor ?? 0n,
      deliveredAt: c.payment.collectedAt!,
    }))
    .sort(
      (a, b) =>
        a.deliveredAt.getTime() - b.deliveredAt.getTime() || a.paymentId.localeCompare(b.paymentId),
    );

const record = (r: Row): HandInRecord => ({
  id: r.id,
  receiptNumber: receiptNumberText(r.receiptNumber),
  courierId: r.courierId,
  marketId: r.marketId,
  currency: r.currency,
  amountMinor: r.amountMinor,
  receivedBy: r.receivedBy,
  note: r.note,
  createdAt: r.createdAt,
  answerRequested: r.answerRequested,
  orders: coveredOrders(r.coverage),
  answer: r.answer
    ? {
        answer: r.answer.answer,
        claimedMinor: r.answer.claimedMinor,
        note: r.answer.note,
        answeredAt: r.answer.answeredAt,
      }
    : null,
  review: r.review
    ? { reviewedBy: r.review.reviewedBy, note: r.review.note, reviewedAt: r.review.reviewedAt }
    : null,
});

/**
 * Hand-ins as records (T-SETTLEMENT-009; D-012): which orders each covers, the courier's one
 * answer and a second person's review of a dispute. None of it changes money: a correction is a
 * ledger adjustment.
 */
@Injectable()
export class CashHandInService {
  constructor(private readonly prisma: PrismaService) {}

  openOrders(
    courierId: string,
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<OpenCashOrder[]> {
    return openCashOrders(db, courierId, marketId);
  }

  async get(id: string, db: TransactionClient = this.prisma): Promise<HandInRecord> {
    const row = await db.courierCashHandover.findUnique({ where: { id }, include: WITH_DETAIL });
    if (!row) throw notFound();
    return record(row);
  }

  /** The newest hand-ins of a courier in one market. */
  async recent(courierId: string, marketId: string, take: number): Promise<HandInRecord[]> {
    const rows = await this.prisma.courierCashHandover.findMany({
      where: { courierId, marketId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include: WITH_DETAIL,
    });
    return rows.map(record);
  }

  /** A courier's own hand-ins, newest first, one page. */
  async page(
    courierId: string,
    limit: number,
    cursor?: string,
  ): Promise<{ items: HandInRecord[]; nextCursor: string | null }> {
    if (cursor) {
      const own = await this.prisma.courierCashHandover.count({ where: { id: cursor, courierId } });
      if (!own) throw unknownCursor();
    }
    const rows = await this.prisma.courierCashHandover.findMany({
      where: { courierId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: WITH_DETAIL,
    });
    const items = rows.slice(0, limit).map(record);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
  }

  /** Hand-ins waiting for the courier's answer, oldest first. */
  async awaitingAnswer(courierId: string): Promise<HandInRecord[]> {
    const rows = await this.prisma.courierCashHandover.findMany({
      where: { courierId, answerRequested: true, answer: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
      include: WITH_DETAIL,
    });
    return rows.map(record);
  }

  /**
   * What Finance has to look at in a market: disputes (not reviewed first) and hand-ins nobody
   * answered for longer than `unansweredBefore` allows.
   */
  async needingAttention(marketId: string, unansweredBefore: Date): Promise<HandInRecord[]> {
    const find = (
      where: Prisma.CourierCashHandoverWhereInput,
      orderBy: Prisma.CourierCashHandoverOrderByWithRelationInput[] = [
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      take = 200,
    ) =>
      this.prisma.courierCashHandover.findMany({
        where: { marketId, ...where },
        orderBy,
        take,
        include: WITH_DETAIL,
      });
    const [open, unanswered, reviewed] = await Promise.all([
      find({ answer: { answer: 'DISPUTED' }, review: null }),
      find({ answerRequested: true, answer: null, createdAt: { lt: unansweredBefore } }),
      // The latest reviews, newest first: an oldest-first cap would hide every new one.
      find({ review: { isNot: null } }, [{ review: { reviewedAt: 'desc' } }, { id: 'asc' }], 20),
    ]);
    return [...open, ...unanswered, ...reviewed].map(record);
  }

  /** The courier's one answer. Another courier's hand-in does not exist for them. */
  async answer(
    tx: TransactionClient,
    input: {
      id: string;
      courierId: string;
      answer: HandInAnswerKind;
      claimedMinor: bigint | null;
      note: string | null;
    },
  ): Promise<HandInRecord> {
    // Serialized per courier, so two answers at once give one record and one clear refusal.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('courier-cash:' || ${input.courierId}))`;
    const before = await this.get(input.id, tx);
    if (before.courierId !== input.courierId) throw notFound();
    if (before.answer) {
      throw new DomainError(
        'CONFLICT',
        'HAND_IN_ALREADY_ANSWERED',
        'You already answered this hand-in.',
      );
    }
    const disputed = input.answer === 'DISPUTED';
    if (disputed) {
      const claimed = input.claimedMinor;
      const note = input.note?.trim() ?? '';
      if (claimed === null || claimed < 0n || claimed > 10n ** 15n) {
        throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'Enter the amount you gave.', [
          { field: 'claimedMinor', issue: 'whole minor units' },
        ]);
      }
      if (note.length < 3) {
        throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Say what is wrong.', [
          { field: 'note', issue: '3–500 characters' },
        ]);
      }
      if (claimed === before.amountMinor) {
        throw new DomainError(
          'RULE_VIOLATION',
          'DISPUTE_AMOUNT_MATCHES',
          'That is the recorded amount. Confirm it, or enter another amount.',
          [{ field: 'claimedMinor', issue: 'equals the recorded amount' }],
        );
      }
    }
    await tx.courierCashHandoverAnswer.create({
      data: {
        handoverId: input.id,
        courierId: input.courierId,
        answer: input.answer,
        claimedMinor: disputed ? input.claimedMinor : null,
        note: disputed ? input.note!.trim() : null,
      },
    });
    return this.get(input.id, tx);
  }

  /** A second person (not who recorded it, not the courier) notes a dispute as reviewed, once. */
  async review(
    tx: TransactionClient,
    input: { id: string; actorId: string; note: string },
  ): Promise<HandInRecord> {
    const peek = await this.get(input.id, tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('courier-cash:' || ${peek.courierId}))`;
    const d = await this.get(input.id, tx);
    if (d.answer?.answer !== 'DISPUTED') {
      throw new DomainError(
        'RULE_VIOLATION',
        'HAND_IN_NOT_DISPUTED',
        'Only a disputed hand-in is reviewed.',
      );
    }
    if (d.receivedBy === input.actorId || d.courierId === input.actorId) {
      throw new DomainError(
        'FORBIDDEN',
        'FOUR_EYES_REQUIRED',
        'Someone other than the person who recorded it must review it.',
      );
    }
    if (d.review) {
      throw new DomainError(
        'CONFLICT',
        'HAND_IN_ALREADY_REVIEWED',
        'This dispute was already reviewed.',
      );
    }
    const note = input.note.trim();
    if (note.length < 3 || note.length > 500) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A note is required.', [
        { field: 'note', issue: '3–500 characters' },
      ]);
    }
    await tx.courierCashDisputeReview.create({
      data: { handoverId: input.id, reviewedBy: input.actorId, note },
    });
    return this.get(input.id, tx);
  }

  /** The orders each declared shortage covers, by shortage id. */
  async ordersOfShortages(ids: readonly string[]): Promise<Map<string, CoveredOrder[]>> {
    const rows = await this.prisma.courierCashCoverage.findMany({
      where: { discrepancyId: { in: [...ids] } },
      include: WITH_DETAIL.coverage.include,
    });
    const by = new Map<string, Row['coverage']>();
    for (const r of rows) {
      by.set(r.discrepancyId!, [...(by.get(r.discrepancyId!) ?? []), r]);
    }
    return new Map([...by].map(([id, list]) => [id, coveredOrders(list)]));
  }
}
