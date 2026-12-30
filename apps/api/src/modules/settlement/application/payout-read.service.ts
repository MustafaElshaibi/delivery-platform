import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PartyNames } from '../../ledger/ledger.public.js';
import type { Stream } from '../domain/statement.js';
import { PayoutWaiting, type PayableFrom } from './payout-waiting.service.js';
import { DEFAULT_PAGE, MAX_PAGE, type Page } from './settlement-read.service.js';

export interface PayoutFilter extends Page {
  marketId?: string;
  partyId?: string;
  status?: string;
  /** Only payouts allocated (in part) to this statement. */
  statementId?: string;
}
export interface DestinationFilter extends Page {
  marketId?: string;
  partyId?: string;
}
export interface CollectionFilter extends Page {
  statementId?: string;
  status?: string;
}

const PAYOUT = {
  destination: { select: { maskedDetails: true } },
  allocations: {
    select: { statementId: true, amountMinor: true, statement: { select: { periodEnd: true } } },
    orderBy: { statementId: 'asc' },
  },
  cases: { orderBy: { id: 'asc' } },
} satisfies Prisma.SettlementPayoutInclude;

type PayoutRow = Prisma.SettlementPayoutGetPayload<{ include: typeof PAYOUT }>;

/** A payout not sent yet waits for its latest statement (D-074l); a sent one waits for nothing. */
function payoutPayableFrom(p: PayoutRow, from: PayableFrom): Date | null {
  if (p.status !== 'PREPARED' && p.status !== 'APPROVED') return null;
  const dates = p.allocations.flatMap((a) => from(a.statement.periodEnd) ?? []);
  return dates.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

function payoutView(p: PayoutRow, names: ReadonlyMap<string, string>, from: PayableFrom) {
  return {
    payableFrom: payoutPayableFrom(p, from)?.toISOString() ?? null,
    id: p.id,
    partyType: p.partyType,
    partyId: p.partyId,
    partyName: PartyNames.nameOf(names, p),
    marketId: p.marketId,
    currency: p.currency,
    stream: p.stream,
    amountMinor: p.amountMinor.toString(),
    method: p.method,
    status: p.status,
    version: p.version,
    approvalHash: p.approvalHash,
    destinationId: p.destinationId,
    destinationVersion: p.destinationVersion,
    maskedDestination: p.destination.maskedDetails,
    allocations: p.allocations.map((a) => ({
      statementId: a.statementId,
      amountMinor: a.amountMinor.toString(),
    })),
    preparedBy: p.preparedBy,
    approvedBy: p.approvedBy,
    executedBy: p.executedBy,
    confirmedBy: p.confirmedBy,
    expiresAt: p.expiresAt.toISOString(),
    processingAt: iso(p.processingAt),
    outcomeAt: iso(p.outcomeAt),
    externalReference: p.externalReference,
    evidenceReference: p.evidenceReference,
    failureCode: p.failureCode,
    closeReason: p.closeReason,
    ledgerTransactionId: p.ledgerTransactionId,
    retryOfPayoutId: p.retryOfPayoutId,
    providerKey: p.providerKey,
    providerRef: p.providerRef,
    unknownSince: iso(p.unknownSince),
    feeMinor: p.feeMinor.toString(),
    feeReference: p.feeReference,
    feeLedgerTransactionId: p.feeLedgerTransactionId,
    returnedAt: iso(p.returnedAt),
    returnEvidenceReference: p.returnEvidenceReference,
    returnLedgerTransactionId: p.returnLedgerTransactionId,
    cases: p.cases.map((c) => ({
      id: c.id,
      kind: c.kind,
      status: c.status,
      checks: c.checks,
      nextCheckAt: iso(c.nextCheckAt),
      escalatedAt: iso(c.escalatedAt),
      proposedBy: c.proposedBy,
      approvedBy: c.approvedBy,
      resolution: c.resolution,
      observedAmountMinor: c.observedAmountMinor?.toString() ?? null,
      observedCurrency: c.observedCurrency,
      createdAt: c.createdAt.toISOString(),
      resolvedAt: iso(c.resolvedAt),
    })),
    createdAt: p.createdAt.toISOString(),
  };
}

// Never `encryptedDetails`: only the mask leaves the service.
const DESTINATION = {
  id: true,
  partyType: true,
  partyId: true,
  marketId: true,
  currency: true,
  method: true,
  version: true,
  status: true,
  maskedDetails: true,
  proposedBy: true,
  verifiedBy: true,
  closeReason: true,
  reverificationRequiredAt: true,
  reverificationPayoutId: true,
  createdAt: true,
} satisfies Prisma.PayoutDestinationSelect;

type DestinationRow = Prisma.PayoutDestinationGetPayload<{ select: typeof DESTINATION }>;

const destinationView = (d: DestinationRow, names: ReadonlyMap<string, string>) => ({
  ...d,
  partyName: PartyNames.nameOf(names, d),
  createdAt: d.createdAt.toISOString(),
  reverificationRequiredAt: iso(d.reverificationRequiredAt),
});

type CollectionRow = Prisma.SettlementCollectionGetPayload<object>;

const collectionView = (c: CollectionRow) => ({
  id: c.id,
  statementId: c.statementId,
  amountMinor: c.amountMinor.toString(),
  channel: c.channel,
  externalReference: c.externalReference,
  status: c.status,
  recordedBy: c.recordedBy,
  confirmedBy: c.confirmedBy,
  rejectReason: c.rejectReason,
  ledgerTransactionId: c.ledgerTransactionId,
  createdAt: c.createdAt.toISOString(),
  decidedAt: iso(c.decidedAt),
});

const sizeOf = (limit: number | undefined) => Math.min(limit ?? DEFAULT_PAGE, MAX_PAGE);

function pageOf<R extends { id: string }, V>(rows: R[], limit: number, view: (r: R) => V) {
  const items = rows.slice(0, limit);
  return {
    items: items.map((r) => view(r)),
    nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
  };
}

const before = (cursor: string | undefined) => (cursor ? { id: { lt: cursor } } : {});

/** Read-only payout, destination and collection queries, newest first. */
@Injectable()
export class PayoutReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partyNames: PartyNames,
    private readonly waiting: PayoutWaiting,
  ) {}

  private async views(rows: PayoutRow[]) {
    const names = await this.partyNames.lookup(rows);
    const rules = new Map<string, PayableFrom>();
    for (const p of rows) {
      const key = `${p.stream} ${p.marketId}`;
      if (!rules.has(key)) {
        rules.set(key, await this.waiting.rule(p.stream as Stream, p.marketId));
      }
    }
    return (p: PayoutRow) => payoutView(p, names, rules.get(`${p.stream} ${p.marketId}`)!);
  }

  async payouts(filter: PayoutFilter) {
    const limit = sizeOf(filter.limit);
    const rows = await this.prisma.settlementPayout.findMany({
      where: {
        marketId: filter.marketId,
        partyId: filter.partyId,
        status: filter.status,
        ...(filter.statementId
          ? { allocations: { some: { statementId: filter.statementId } } }
          : {}),
        ...before(filter.cursor),
      },
      include: PAYOUT,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    return pageOf(rows, limit, await this.views(rows.slice(0, limit)));
  }

  async payout(id: string) {
    const row = await this.prisma.settlementPayout.findUnique({
      where: { id },
      include: PAYOUT,
    });
    if (!row) throw new DomainError('NOT_FOUND', 'PAYOUT_NOT_FOUND', 'Payout not found.');
    return (await this.views([row]))(row);
  }

  async destinations(filter: DestinationFilter) {
    const limit = sizeOf(filter.limit);
    const rows = await this.prisma.payoutDestination.findMany({
      where: { marketId: filter.marketId, partyId: filter.partyId, ...before(filter.cursor) },
      select: DESTINATION,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const names = await this.partyNames.lookup(rows.slice(0, limit));
    return pageOf(rows, limit, (d) => destinationView(d, names));
  }

  async destination(id: string) {
    const row = await this.prisma.payoutDestination.findUniqueOrThrow({
      where: { id },
      select: DESTINATION,
    });
    return destinationView(row, await this.partyNames.lookup([row]));
  }

  async collections(filter: CollectionFilter) {
    const limit = sizeOf(filter.limit);
    const rows = await this.prisma.settlementCollection.findMany({
      where: {
        statementId: filter.statementId,
        status: filter.status,
        ...before(filter.cursor),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    return pageOf(rows, limit, collectionView);
  }

  async collection(id: string) {
    const row = await this.prisma.settlementCollection.findUniqueOrThrow({ where: { id } });
    return collectionView(row);
  }

  /**
   * What a party sees of the payouts on its own statement (already authorized): only those that
   * were sent, with the masked destination.
   */
  async partyPayouts(statementId: string) {
    const rows = await this.prisma.settlementPayoutAllocation.findMany({
      where: {
        statementId,
        payout: { status: { in: ['PROCESSING', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'RETURNED'] } },
      },
      select: {
        amountMinor: true,
        payout: {
          select: {
            id: true,
            status: true,
            method: true,
            amountMinor: true,
            processingAt: true,
            outcomeAt: true,
            destination: { select: { maskedDetails: true } },
          },
        },
      },
      orderBy: { payoutId: 'asc' },
    });
    return rows.map(({ amountMinor, payout }) => ({
      id: payout.id,
      status: payout.status,
      method: payout.method,
      amountMinor: amountMinor.toString(),
      totalAmountMinor: payout.amountMinor.toString(),
      maskedDestination: payout.destination.maskedDetails,
      sentAt: iso(payout.processingAt),
      outcomeAt: iso(payout.outcomeAt),
    }));
  }
}
