import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { PostingService } from '../../ledger/ledger.public.js';
import { type Actor, assertPayoutsEnabled, fourEyesRequired } from './settlement-actor.js';
import { lockParty, lockStatements, reasonOf, statementNotFound } from './statement-lock.js';
import { rederiveStatements } from './statement-status.js';

export interface RecordCollectionInput {
  statementId: string;
  amountMinor: bigint;
  channel: 'BANK_TRANSFER' | 'CASH';
  externalReference: string;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'SETTLEMENT_COLLECTION_NOT_FOUND', 'Collection not found.');

const notCollectible = (message: string) =>
  new DomainError('RULE_VIOLATION', 'COLLECTION_NOT_ALLOWED', message);

const notRecorded = () =>
  new DomainError('CONFLICT', 'COLLECTION_STATE', 'This collection was already decided.');

/**
 * Money received from a merchant who owes the platform (settlement-lifecycle §5.4). One person
 * records the receipt, another confirms it; the confirmation posts N15, claims its receivable
 * entry for the same statement and adds to what was collected.
 */
@Injectable()
export class CollectionService {
  constructor(
    private readonly posting: PostingService,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async record(tx: TransactionClient, input: RecordCollectionInput, actor: Actor): Promise<string> {
    const externalReference = input.externalReference.trim();
    if (externalReference.length < 3 || externalReference.length > 200) {
      throw new DomainError(
        'INVALID_INPUT',
        'PAYOUT_EVIDENCE_REQUIRED',
        'A reference is required.',
        [{ field: 'externalReference', issue: '3–200 characters' }],
      );
    }
    const statement = await this.lockStatement(tx, input.statementId);
    this.assertCollectible(statement, input.amountMinor);
    const created = await tx.settlementCollection.create({
      data: {
        statementId: input.statementId,
        amountMinor: input.amountMinor,
        channel: input.channel,
        externalReference,
        recordedBy: actor.userId,
      },
      select: { id: true },
    });
    await this.log(tx, actor, created.id, 'settlement.collection_recorded', {
      amountMinor: input.amountMinor.toString(),
    });
    return created.id;
  }

  async confirm(tx: TransactionClient, collectionId: string, actor: Actor): Promise<void> {
    assertPayoutsEnabled(this.env);
    const found = await tx.settlementCollection.findUnique({
      where: { id: collectionId },
      select: { statementId: true },
    });
    if (!found) throw notFound();
    const statement = await this.lockStatement(tx, found.statementId);
    const collection = await this.lockCollection(tx, collectionId);
    if (collection.status !== 'RECORDED') throw notRecorded();
    if (collection.recordedBy === actor.userId) {
      throw fourEyesRequired('A different person must confirm this collection.');
    }
    this.assertCollectible(statement, collection.amountMinor);

    const posted = await this.posting.record(tx, {
      rule: `settlement.collection_received.${collection.channel === 'CASH' ? 'cash' : 'bank'}`,
      sourceId: collectionId,
      marketId: statement.marketId,
      currency: statement.currency,
      input: { merchantId: statement.partyId, amountMinor: collection.amountMinor },
      description: 'Settlement collection',
    });
    if (!posted?.entryIds) throw notRecorded();
    // The second line is the receivable: claimed so that no later statement counts it again.
    await tx.settlementEntryClaim.create({
      data: {
        ledgerEntryId: posted.entryIds[1]!,
        statementId: collection.statementId,
        claimType: 'OWN_POSTING',
      },
    });
    await tx.settlementCollection.update({
      where: { id: collectionId },
      data: {
        status: 'CONFIRMED',
        confirmedBy: actor.userId,
        decidedAt: new Date(),
        ledgerTransactionId: posted.transactionId,
      },
      select: { id: true },
    });
    await rederiveStatements(tx, [collection.statementId]);
    await this.log(tx, actor, collectionId, 'settlement.collection_confirmed', {
      ledgerTransactionId: posted.transactionId,
    });
  }

  async reject(
    tx: TransactionClient,
    collectionId: string,
    reason: string,
    actor: Actor,
  ): Promise<void> {
    const rejectReason = reasonOf(reason);
    const found = await tx.settlementCollection.findUnique({
      where: { id: collectionId },
      select: { statementId: true },
    });
    if (!found) throw notFound();
    await this.lockStatement(tx, found.statementId);
    const collection = await this.lockCollection(tx, collectionId);
    if (collection.status !== 'RECORDED') throw notRecorded();
    await tx.settlementCollection.update({
      where: { id: collectionId },
      data: {
        status: 'REJECTED',
        rejectedBy: actor.userId,
        rejectReason,
        decidedAt: new Date(),
      },
      select: { id: true },
    });
    await this.log(tx, actor, collectionId, 'settlement.collection_rejected', {
      reason: rejectReason,
    });
  }

  private async lockStatement(tx: TransactionClient, statementId: string) {
    const select = {
      stream: true,
      partyId: true,
      marketId: true,
      currency: true,
      status: true,
      receivableMinor: true,
      collectedMinor: true,
      carryOut: { select: { toStatementId: true } },
    } as const;
    const scope = await tx.settlementStatement.findUnique({ where: { id: statementId }, select });
    if (!scope) throw statementNotFound();
    await lockParty(tx, scope.stream, scope.partyId, scope.marketId);
    await lockStatements(tx, [statementId]);
    return tx.settlementStatement.findUniqueOrThrow({ where: { id: statementId }, select });
  }

  private async lockCollection(tx: TransactionClient, id: string) {
    await tx.$queryRaw`
      SELECT id::text FROM settlement_collections WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.settlementCollection.findUniqueOrThrow({ where: { id } });
  }

  private assertCollectible(
    s: {
      stream: string;
      status: string;
      receivableMinor: bigint;
      collectedMinor: bigint;
      carryOut: unknown;
    },
    amountMinor: bigint,
  ): void {
    // A courier's debt is never collected here (D-012).
    if (s.stream !== 'MERCHANT') throw notCollectible('Only a merchant statement is collected.');
    if (s.status !== 'APPROVED') throw notCollectible(`This statement is ${s.status}.`);
    if (s.carryOut) throw notCollectible('This statement is being carried into a later one.');
    if (amountMinor <= 0n || amountMinor > s.receivableMinor - s.collectedMinor) {
      throw new DomainError(
        'RULE_VIOLATION',
        'COLLECTION_EXCEEDS_RECEIVABLE',
        'The amount exceeds what the merchant still owes.',
      );
    }
  }

  private log(
    tx: TransactionClient,
    actor: Actor,
    collectionId: string,
    action: string,
    metadata?: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'settlement_collection',
        resourceId: collectionId,
        requestId: actor.requestId,
        metadata,
      },
      tx,
    );
  }
}
