import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { LedgerSettlementReader, PostingService } from '../../ledger/ledger.public.js';
import { normalisationOffset } from '../domain/normalise.js';
import { type Stream, STREAM_SPECS } from '../domain/statement.js';
import {
  assertUnchanged,
  lockParty,
  lockStatements,
  reasonOf,
  statementNotFound,
} from './statement-lock.js';

export const STATEMENT_APPROVED_EVENT = 'settlement.statement_approved';
export const NORMALISATION_RULE = 'settlement.normalised.merchant';

export interface StatementAction {
  statementId: string;
  actorId: string;
  /** The version and content hash the caller saw. */
  expectedVersion: number;
  expectedHash: string;
  requestId?: string;
}

interface CurrentStatement {
  status: string;
  version: number;
  contentHash: string;
  submittedBy: string | null;
  stream: string;
  partyId: string;
  marketId: string;
  currency: string;
  netMinor: bigint;
}

// Never the whole row: the client cannot read period_start back when it is -infinity.
const CURRENT = {
  status: true,
  version: true,
  contentHash: true,
  submittedBy: true,
  stream: true,
  partyId: true,
  marketId: true,
  currency: true,
  netMinor: true,
} as const;

const TX = { maxWait: 10_000, timeout: 60_000 };

const fourEyes = () =>
  new DomainError(
    'FORBIDDEN',
    'FOUR_EYES_REQUIRED',
    'A different person must decide this statement.',
  );

const notPending = () =>
  new DomainError(
    'CONFLICT',
    'SETTLEMENT_NOT_PENDING_APPROVAL',
    'Only a submitted statement can be decided.',
  );

/**
 * The approval side of the statement state machine (settlement-lifecycle §4.1, §4.4): submit,
 * return and approve. Four eyes are checked here by user id and again by a CHECK constraint.
 * Approval posts the merchant offset (N11) and completes the carries, in one transaction.
 */
@Injectable()
export class StatementApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly ledger: LedgerSettlementReader,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
  ) {}

  /** DRAFT → PENDING_APPROVAL. */
  async submit(input: StatementAction): Promise<void> {
    await this.transition(input, async (tx, current) => {
      if (current.status !== 'DRAFT') {
        throw new DomainError(
          'CONFLICT',
          'SETTLEMENT_NOT_DRAFT',
          'Only a draft statement can be submitted.',
        );
      }
      assertUnchanged(current, input);
      await tx.settlementStatement.updateMany({
        where: { id: input.statementId },
        data: {
          status: 'PENDING_APPROVAL',
          submittedBy: input.actorId,
          submittedAt: new Date(),
          returnedReason: null,
          version: { increment: 1 },
        },
      });
      await this.record(tx, input, 'settlement.statement_submitted');
    });
  }

  /** PENDING_APPROVAL → DRAFT: the approver disagrees. Fixing it means void and rebuild. */
  async returnToDraft(input: StatementAction & { reason: string }): Promise<void> {
    const reason = reasonOf(input.reason);
    await this.transition(input, async (tx, current) => {
      if (current.status !== 'PENDING_APPROVAL') throw notPending();
      if (current.submittedBy === input.actorId) throw fourEyes();
      assertUnchanged(current, input);
      await tx.settlementStatement.updateMany({
        where: { id: input.statementId },
        data: {
          status: 'DRAFT',
          submittedBy: null,
          submittedAt: null,
          returnedReason: reason,
          version: { increment: 1 },
        },
      });
      await this.record(tx, input, 'settlement.statement_returned', { reason });
    });
  }

  /**
   * PENDING_APPROVAL → APPROVED by a different person. In the same transaction: the merchant
   * offset is posted and claimed, the carried sources become CARRIED_FORWARD, and a statement with
   * nothing to pay or collect becomes PAID.
   */
  async approve(input: StatementAction): Promise<void> {
    await this.transition(input, async (tx, current, sources) => {
      if (current.status !== 'PENDING_APPROVAL') throw notPending();
      if (current.submittedBy === input.actorId) throw fourEyes();
      assertUnchanged(current, input);

      const normalisationTransactionId =
        current.stream === 'MERCHANT' ? await this.normalise(tx, input.statementId, current) : null;
      await tx.settlementStatement.updateMany({
        where: { id: input.statementId },
        data: {
          status: 'APPROVED',
          approvedBy: input.actorId,
          approvedAt: new Date(),
          approvedHash: current.contentHash,
          normalisationTransactionId,
          version: { increment: 1 },
        },
      });
      // Only now: the database accepts a carried source only under an approved carrier.
      if (sources.length > 0) {
        await tx.settlementStatement.updateMany({
          where: { id: { in: sources } },
          data: {
            status: 'CARRIED_FORWARD',
            carriedToStatementId: input.statementId,
            version: { increment: 1 },
          },
        });
      }
      if (current.netMinor === 0n) {
        await tx.settlementStatement.updateMany({
          where: { id: input.statementId },
          data: { status: 'PAID', version: { increment: 1 } },
        });
      }
      await this.outbox.append(tx, {
        eventType: STATEMENT_APPROVED_EVENT,
        aggregateType: 'settlement_statement',
        aggregateId: input.statementId,
        payload: { statementId: input.statementId },
      });
      await this.record(tx, input, 'settlement.statement_approved', {
        normalisationTransactionId,
        carriedStatementIds: sources,
      });
    });
  }

  /**
   * One transaction under the party lock, with the statement and the sources it carries locked in
   * id order. The set of sources cannot change meanwhile: carries are written only while building.
   */
  private async transition(
    input: StatementAction,
    apply: (tx: TransactionClient, current: CurrentStatement, sources: string[]) => Promise<void>,
  ): Promise<void> {
    const party = await this.prisma.settlementStatement.findUnique({
      where: { id: input.statementId },
      select: { stream: true, partyId: true, marketId: true },
    });
    if (!party) throw statementNotFound();
    await this.prisma.$transaction(async (tx) => {
      await lockParty(tx, party.stream, party.partyId, party.marketId);
      const carries = await tx.settlementCarry.findMany({
        where: { toStatementId: input.statementId },
        select: { fromStatementId: true },
        orderBy: { fromStatementId: 'asc' },
      });
      const sources = carries.map((c) => c.fromStatementId);
      await lockStatements(tx, [input.statementId, ...sources]);
      const current = await tx.settlementStatement.findUniqueOrThrow({
        where: { id: input.statementId },
        select: CURRENT,
      });
      await apply(tx, current, sources);
    }, TX);
  }

  /** Posts N11 when the statement holds both a payable and a receivable; claims its entries. */
  private async normalise(
    tx: TransactionClient,
    statementId: string,
    current: CurrentStatement,
  ): Promise<string | null> {
    const lines = await tx.settlementStatementLine.findMany({
      where: { statementId },
      select: { accountCode: true, effectMinor: true },
    });
    const sum = (code: string) =>
      lines.filter((l) => l.accountCode === code).reduce((total, l) => total + l.effectMinor, 0n);
    // Effects are credit − debit, so the receivable (Dr − Cr) is the negation.
    const offsetMinor = normalisationOffset(sum('merchant_payable'), -sum('merchant_receivable'));
    if (offsetMinor === 0n) return null;

    const posted = await this.posting.record(tx, {
      rule: NORMALISATION_RULE,
      sourceId: statementId,
      marketId: current.marketId,
      currency: current.currency,
      input: { merchantId: current.partyId, offsetMinor },
      description: 'Settlement statement normalisation',
    });
    if (!posted) throw new Error('A non-zero normalisation produced no posting.');
    const spec = STREAM_SPECS[current.stream as Stream];
    const entryIds = await this.ledger.entryIdsOfTransaction(
      tx,
      {
        marketId: current.marketId,
        currency: current.currency,
        ownerType: spec.partyType,
        codes: spec.codes,
      },
      current.partyId,
      posted.transactionId,
    );
    // The statement's own posting: claimed so that no later statement counts it.
    await tx.settlementEntryClaim.createMany({
      data: entryIds.map((ledgerEntryId) => ({
        ledgerEntryId,
        statementId,
        claimType: 'OWN_POSTING',
      })),
    });
    return posted.transactionId;
  }

  private record(
    tx: TransactionClient,
    input: StatementAction,
    action: string,
    metadata?: Record<string, string | string[] | null>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: input.actorId,
        action,
        resourceType: 'settlement_statement',
        resourceId: input.statementId,
        requestId: input.requestId,
        metadata,
      },
      tx,
    );
  }
}
