import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { LedgerService, PostingService } from '../../ledger/ledger.public.js';
import { oldestHeldAt } from '../domain/cash-reconciliation.js';
import {
  assertCanDecide,
  assertCanPropose,
  assertResolutionFits,
  cleanReason,
  type DiscrepancyCustody,
  type DiscrepancyKind,
  type DiscrepancyStatus,
  type Resolution,
  resolvableShortage,
} from '../domain/cash-review.js';
import { allocate } from '../domain/cash-hand-in.js';
import { openCashOrders } from './cash-coverage.js';
import { CASH_KINDS, CashPostingsService } from './cash-postings.service.js';
import { PaymentsService } from './payments.service.js';

/** Kinds of the review postings (part of the ledger's duplicate barrier). */
export const REVIEW_KINDS = {
  shortage: 'cash.remittance_shortage',
  resolved: 'cash.discrepancy_resolved',
} as const;

export type { Resolution };

export interface DiscrepancyView {
  id: string;
  kind: DiscrepancyKind;
  status: DiscrepancyStatus;
  /** Whose cash: MERCHANT differences are reviewed only and post nothing. */
  custody: DiscrepancyCustody;
  courierId: string;
  marketId: string;
  currency: string;
  paymentId: string | null;
  expectedMinor: string;
  collectedMinor: string;
  differenceMinor: string;
  /** Missing cash the courier brought before the review (confirmed records, D-173e). */
  broughtMinor: string;
  note: string | null;
  recordedBy: string | null;
  createdAt: Date;
  proposedResolution: Resolution | null;
  proposalReason: string | null;
  proposedBy: string | null;
  proposedAt: Date | null;
  resolution: Resolution | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
}

/** A courier's cash in one market, as payments and handovers record it (not the books). */
export interface CourierCashFigures {
  collectedMinor: bigint;
  handedInMinor: bigint;
  /** Declared short at a close (moved to suspense; still unresolved or not). */
  remittanceShortageMinor: bigint;
  /** In hand: collected − handed in − declared short. */
  heldMinor: bigint;
  /** Remittance shortages not resolved yet: still the courier's custody for the limit (D-012). */
  openShortageMinor: bigint;
  oldestHeldAt: Date | null;
}

export const lockCourierCash = (tx: TransactionClient, courierId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('courier-cash:' || ${courierId}))`;

const notFound = () =>
  new DomainError('NOT_FOUND', 'DISCREPANCY_NOT_FOUND', 'This cash difference does not exist.');

const cashChanged = (heldMinor: bigint) =>
  new DomainError(
    'CONFLICT',
    'CASH_CHANGED',
    "The courier's cash changed since you looked. Check the new amount and count again.",
    [{ field: 'expectedHeldMinor', issue: `held now ${heldMinor}` }],
  );

/**
 * Courier cash reconciliation (T-SETTLEMENT-003; D-012, D-017b). Finance closes a courier's cash:
 * what was counted is a handover, the rest is a remittance shortage with a reason, moved to
 * suspense in the books. Shortages (remittance and customer collection) are resolved by review: one
 * person proposes, a different person approves; the approved resolution moves the amount out of
 * suspense. Nothing becomes courier debt without that approval. Development posting rules.
 */
@Injectable()
export class CashReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly postings: CashPostingsService,
    private readonly ledger: LedgerService,
    private readonly rules: PostingService,
  ) {}

  async figures(
    db: TransactionClient,
    courierId: string,
    marketId: string,
  ): Promise<CourierCashFigures> {
    const base = await this.payments.cashSummary(db, courierId, marketId);
    const remittanceShortageMinor = base.shortageMinor;
    // The oldest cash is the oldest order nothing covers yet (an order left out stays old).
    const open = await openCashOrders(db, courierId, marketId);
    return {
      collectedMinor: base.collectedMinor,
      handedInMinor: base.handedInMinor,
      remittanceShortageMinor,
      heldMinor: base.heldMinor,
      openShortageMinor: base.openShortageMinor,
      oldestHeldAt: oldestHeldAt(
        open.map((o) => ({ amountMinor: o.openMinor, at: o.collectedAt })),
        0n,
      ),
    };
  }

  /**
   * Finance counted the courier's cash and the courier says that is all: the counted amount is
   * handed in; whatever is missing is declared short with a reason (four eyes resolve it later).
   * Serialized per courier with handovers. Returns what was written.
   */
  async closeRemittance(
    tx: TransactionClient,
    input: {
      courierId: string;
      marketId: string;
      currency: string;
      countedMinor: bigint;
      /** The cash in hand Finance saw when counting; refused if it changed since (409). */
      expectedHeldMinor: bigint;
      reason: string | undefined;
      actorId: string;
      /** The orders the counted amount covers first; then the oldest. */
      paymentIds?: readonly string[] | undefined;
    },
  ): Promise<{ handoverId: string | null; discrepancyId: string | null; shortageMinor: bigint }> {
    if (input.countedMinor < 0n || input.countedMinor > 10n ** 15n) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The counted amount is not valid.');
    }
    await lockCourierCash(tx, input.courierId);
    const before = await this.figures(tx, input.courierId, input.marketId);
    if (before.heldMinor <= 0n) {
      throw new DomainError(
        'RULE_VIOLATION',
        'NO_CASH_HELD',
        'This courier holds no cash in this market.',
      );
    }
    // Cash collected (or handed in) after Finance looked must never be declared short.
    if (before.heldMinor !== input.expectedHeldMinor) throw cashChanged(before.heldMinor);
    if (input.countedMinor > before.heldMinor) {
      throw new DomainError(
        'RULE_VIOLATION',
        'HANDOVER_EXCEEDS_HELD_CASH',
        'This is more than the courier holds in this market.',
        [{ field: 'countedMinor', issue: `held ${before.heldMinor}` }],
      );
    }
    if (input.actorId === input.courierId) {
      throw new DomainError(
        'FORBIDDEN',
        'HANDOVER_SELF_RECORD',
        'Someone other than the courier must record their cash.',
      );
    }
    const open = await openCashOrders(tx, input.courierId, input.marketId);
    // A delivery does not take the courier's lock: cash collected since `figures` read it must not
    // enter the split, or more would be covered as short than is declared.
    const openMinor = open.reduce((sum, o) => sum + o.openMinor, 0n);
    if (openMinor !== before.heldMinor) throw cashChanged(openMinor);
    const first = input.paymentIds?.length
      ? await this.payments.chosenOrders(tx, open, { ...input, paymentIds: input.paymentIds })
      : [];
    const { covered, rest } = allocate(
      [...first, ...open.filter((o) => !first.includes(o))],
      input.countedMinor,
    );
    const shortage = before.heldMinor - input.countedMinor;
    const reason = shortage > 0n ? cleanReason(input.reason) : input.reason?.trim() || null;
    let handoverId: string | null = null;
    if (input.countedMinor > 0n) {
      handoverId = await this.payments.writeHandover(
        tx,
        {
          courierId: input.courierId,
          marketId: input.marketId,
          currency: input.currency,
          amountMinor: input.countedMinor,
          note: reason,
          receivedBy: input.actorId,
        },
        covered,
      );
    }
    let discrepancyId: string | null = null;
    if (shortage > 0n) {
      const row = await tx.cashDiscrepancy.create({
        data: {
          kind: 'COURIER_REMITTANCE_SHORTAGE',
          courierId: input.courierId,
          marketId: input.marketId,
          currency: input.currency,
          expectedMinor: before.heldMinor,
          collectedMinor: input.countedMinor,
          differenceMinor: -shortage,
          note: reason,
          recordedBy: input.actorId,
        },
      });
      discrepancyId = row.id;
      await this.payments.writeCoverage(tx, input, { discrepancyId }, rest);
      await this.rules.record(tx, {
        rule: 'cash.remittance_shortage',
        sourceId: row.id,
        marketId: input.marketId,
        currency: input.currency,
        input: { courierId: input.courierId, shortageMinor: shortage },
        description: 'Courier remittance shortage (pending review)',
      });
    }
    return { handoverId, discrepancyId, shortageMinor: shortage };
  }

  async list(filter: {
    marketId: string;
    status?: DiscrepancyStatus;
    courierId?: string;
  }): Promise<DiscrepancyView[]> {
    const rows = await this.prisma.cashDiscrepancy.findMany({
      where: {
        marketId: filter.marketId,
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.courierId ? { courierId: filter.courierId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const brought = await broughtCash(
      this.prisma,
      rows.map((r) => r.id),
    );
    return rows.map((r) => view(r, brought.get(r.id)));
  }

  async get(id: string, db: TransactionClient = this.prisma): Promise<DiscrepancyView> {
    const row = await db.cashDiscrepancy.findUnique({ where: { id } });
    if (!row) throw notFound();
    return view(row, (await broughtCash(db, [id])).get(id));
  }

  /** First pair of eyes: proposes how a difference is settled, with a reason. */
  async propose(
    tx: TransactionClient,
    input: { id: string; resolution: Resolution; reason: string | undefined; actorId: string },
  ): Promise<DiscrepancyView> {
    const reason = cleanReason(input.reason);
    const d = await this.lockAndGet(tx, input.id);
    assertCanPropose(d.status);
    assertResolutionFits(d.custody, input.resolution);
    await this.assertNoCashPending(tx, d.id);
    // Merchant cash: any difference (short, over, disputed) is closed the same way.
    if (d.custody === 'PLATFORM') resolvableShortage(d);
    const changed = await tx.cashDiscrepancy.updateMany({
      where: { id: d.id, status: 'OPEN' },
      data: {
        status: 'PROPOSED',
        proposedResolution: input.resolution,
        proposalReason: reason,
        proposedBy: input.actorId,
        proposedAt: new Date(),
      },
    });
    if (changed.count !== 1) assertCanPropose('PROPOSED');
    return this.get(d.id, tx);
  }

  /**
   * Second pair of eyes approves: the proposed resolution moves the shortage out of suspense in
   * the books. Refused when the shortage was never put in suspense (differences recorded before the
   * books existed): resolving it would unbalance the suspense account. A difference in merchant
   * custody is closed without any posting.
   */
  async approve(
    tx: TransactionClient,
    input: { id: string; actorId: string },
  ): Promise<DiscrepancyView> {
    const d = await this.lockAndGet(tx, input.id);
    assertCanDecide(d, input.actorId);
    assertResolutionFits(d.custody, d.proposedResolution!);
    await this.assertNoCashPending(tx, d.id);
    const resolve = async () => {
      const changed = await tx.cashDiscrepancy.updateMany({
        where: { id: d.id, status: 'PROPOSED', proposedBy: d.proposedBy },
        data: {
          status: 'RESOLVED',
          resolution: d.proposedResolution,
          resolvedBy: input.actorId,
          resolvedAt: new Date(),
        },
      });
      if (changed.count !== 1)
        assertCanDecide({ status: 'RESOLVED', proposedBy: null }, input.actorId);
    };
    if (d.proposedResolution === 'NO_LEDGER_EFFECT') {
      await resolve();
      return this.get(d.id, tx);
    }
    const resolution = d.proposedResolution!;
    // D-173e: cash the courier already brought left suspense then; the review covers the rest.
    const brought = (await broughtCash(tx, [d.id])).get(d.id) ?? 0n;
    const amount = resolvableShortage(d) - brought;
    const source = d.kind === 'COURIER_REMITTANCE_SHORTAGE' ? 'REMITTANCE' : 'COLLECTION';
    const inBooks =
      source === 'REMITTANCE'
        ? await this.ledger.hasPosting(REVIEW_KINDS.shortage, 'cash_discrepancy', d.id, tx)
        : await this.ledger.hasPosting(CASH_KINDS.delivered, 'payment', d.paymentId ?? '', tx);
    if (!inBooks) {
      throw new DomainError(
        'RULE_VIOLATION',
        'DISCREPANCY_NOT_IN_BOOKS',
        'This difference was recorded before the books existed; it cannot be settled through them.',
      );
    }
    await resolve();
    if (amount === 0n) return this.get(d.id, tx);
    await this.rules.record(tx, {
      rule: 'cash.discrepancy_resolved',
      sourceId: d.id,
      marketId: d.marketId,
      currency: d.currency,
      input: {
        source,
        resolution,
        courierId: d.courierId,
        shortageMinor: amount,
      },
      description:
        resolution === 'COURIER_RESPONSIBLE'
          ? 'Cash shortage: courier responsible (approved)'
          : 'Cash shortage written off (approved)',
    });
    return this.get(d.id, tx);
  }

  /** Second pair of eyes rejects: back to OPEN, the proposal cleared (the audit log keeps it). */
  async reject(
    tx: TransactionClient,
    input: { id: string; actorId: string },
  ): Promise<DiscrepancyView> {
    const d = await this.lockAndGet(tx, input.id);
    assertCanDecide(d, input.actorId);
    const changed = await tx.cashDiscrepancy.updateMany({
      where: { id: d.id, status: 'PROPOSED', proposedBy: d.proposedBy },
      data: {
        status: 'OPEN',
        proposedResolution: null,
        proposalReason: null,
        proposedBy: null,
        proposedAt: null,
      },
    });
    if (changed.count !== 1)
      assertCanDecide({ status: 'RESOLVED', proposedBy: null }, input.actorId);
    return this.get(d.id, tx);
  }

  /** The daily record (idempotent per courier, market and local day). True when written now. */
  async recordDay(
    db: TransactionClient,
    row: {
      courierId: string;
      marketId: string;
      currency: string;
      businessDate: string;
      timezone: string;
      heldMinor: bigint;
      booksMinor: bigint;
      openShortageMinor: bigint;
      oldestHeldAt: Date | null;
      dueAfterHours: number;
      overdue: boolean;
    },
  ): Promise<boolean> {
    const written = await db.courierCashReconciliation.createMany({
      data: [{ ...row, businessDate: new Date(`${row.businessDate}T00:00:00Z`) }],
      skipDuplicates: true,
    });
    return written.count === 1;
  }

  async days(marketId: string, businessDate: string) {
    return this.prisma.courierCashReconciliation.findMany({
      where: { marketId, businessDate: new Date(`${businessDate}T00:00:00Z`) },
      orderBy: [{ overdue: 'desc' }, { heldMinor: 'desc' }],
      take: 500,
    });
  }

  /** Couriers with any platform cash activity in a market (collections, handovers or differences). */
  async couriersWithCash(marketId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ courierId: string }[]>`
      SELECT collected_by AS "courierId" FROM payments
       WHERE market_id = ${marketId}::uuid AND status = 'COLLECTED' AND collected_by IS NOT NULL
         AND cash_custody = 'PLATFORM'
      UNION
      SELECT courier_id FROM courier_cash_handovers WHERE market_id = ${marketId}::uuid
      UNION
      SELECT courier_id FROM cash_discrepancies
       WHERE market_id = ${marketId}::uuid AND custody = 'PLATFORM'`;
    return rows.map((r) => r.courierId);
  }

  /** Markets with any platform courier cash activity (the daily run walks them). */
  async marketsWithCash(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ marketId: string }[]>`
      SELECT DISTINCT market_id AS "marketId" FROM payments
       WHERE status = 'COLLECTED' AND cash_custody = 'PLATFORM'
      UNION SELECT DISTINCT market_id FROM courier_cash_handovers`;
    return rows.map((r) => r.marketId);
  }

  booksFor(courierId: string, marketId: string, currency: string, db?: TransactionClient) {
    return this.postings.courierCashInBooks(courierId, marketId, currency, db);
  }

  private async assertNoCashPending(tx: TransactionClient, discrepancyId: string) {
    const pending = await tx.officeCashRecord.count({
      where: { discrepancyId, status: 'PROPOSED' },
    });
    if (pending > 0) {
      throw new DomainError(
        'CONFLICT',
        'CASH_PAYMENT_PENDING',
        'Cash the courier brought for this difference is waiting to be confirmed or rejected.',
      );
    }
  }

  private async lockAndGet(tx: TransactionClient, id: string) {
    const peek = await tx.cashDiscrepancy.findUnique({
      where: { id },
      select: { courierId: true },
    });
    if (!peek) throw notFound();
    await lockCourierCash(tx, peek.courierId);
    return (await tx.cashDiscrepancy.findUnique({ where: { id } }))!;
  }
}

/** Confirmed, not reversed, cash brought per discrepancy. */
export async function broughtCash(
  db: TransactionClient,
  discrepancyIds: readonly string[],
): Promise<Map<string, bigint>> {
  if (discrepancyIds.length === 0) return new Map();
  const rows = await db.officeCashRecord.findMany({
    where: {
      discrepancyId: { in: [...discrepancyIds] },
      status: 'CONFIRMED',
      children: { none: { type: 'REVERSAL', status: 'CONFIRMED' } },
    },
    select: { discrepancyId: true, amountMinor: true },
  });
  const sums = new Map<string, bigint>();
  for (const r of rows) {
    sums.set(r.discrepancyId!, (sums.get(r.discrepancyId!) ?? 0n) + r.amountMinor);
  }
  return sums;
}

function view(
  r: {
    id: string;
    kind: DiscrepancyKind;
    status: DiscrepancyStatus;
    custody: DiscrepancyCustody;
    courierId: string;
    marketId: string;
    currency: string;
    paymentId: string | null;
    expectedMinor: bigint;
    collectedMinor: bigint;
    differenceMinor: bigint;
    note: string | null;
    recordedBy: string | null;
    createdAt: Date;
    proposedResolution: Resolution | null;
    proposalReason: string | null;
    proposedBy: string | null;
    proposedAt: Date | null;
    resolution: Resolution | null;
    resolvedBy: string | null;
    resolvedAt: Date | null;
  },
  broughtMinor = 0n,
): DiscrepancyView {
  return {
    ...r,
    broughtMinor: broughtMinor.toString(),
    expectedMinor: r.expectedMinor.toString(),
    collectedMinor: r.collectedMinor.toString(),
    differenceMinor: r.differenceMinor.toString(),
  };
}
