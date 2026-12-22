import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { fingerprint } from '../domain/gate.js';
import { OutgoingMoneyGate } from './outgoing-money-gate.service.js';
import { OutgoingMoneyWaitingRegistry } from './waiting-work.registry.js';

export interface OutgoingActor {
  userId: string;
  requestId?: string;
}

const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);
const HISTORY = 50;

/**
 * Placing and releasing the hold on outgoing provider money. Stopping takes one person; opening
 * takes two. Every change takes the gate lock exclusively first.
 */
@Injectable()
export class OutgoingMoneyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: OutgoingMoneyGate,
    private readonly waiting: OutgoingMoneyWaitingRegistry,
    private readonly audit: AuditLogService,
  ) {}

  async view() {
    const reading = await this.gate.peek();
    return this.prisma.$transaction(async (tx) => {
      const confirmed = await tx.confirmedDatabaseIdentity.findFirst({ orderBy: { seq: 'desc' } });
      const holds = await tx.outgoingMoneyHold.findMany({
        orderBy: { id: 'desc' },
        take: HISTORY,
      });
      const proposals = await tx.outgoingMoneyReleaseProposal.findMany({
        orderBy: { id: 'desc' },
        take: HISTORY,
      });
      const active = await tx.outgoingMoneyHold.findMany({
        where: { releasedAt: null },
        orderBy: { id: 'asc' },
      });
      const holdView = (h: (typeof holds)[number]) => ({
        id: h.id,
        kind: h.kind,
        reason: h.reason,
        placedBy: h.placedBy,
        placedAt: h.placedAt,
        releasedBy: h.releasedBy,
        releasedAt: h.releasedAt,
      });
      const proposalView = (p: (typeof proposals)[number]) => ({
        id: p.id,
        evidence: p.evidence,
        identityFingerprint: fingerprint(p.identity),
        proposedBy: p.proposedBy,
        proposedAt: p.proposedAt,
        decision: p.decision,
        decidedBy: p.decidedBy,
        decidedAt: p.decidedAt,
        decisionNote: p.decisionNote,
      });
      const pending = proposals.find((p) => p.decision === null);
      return {
        held: reading.causes.length > 0,
        causes: reading.causes,
        currentFingerprint: reading.currentIdentity ? fingerprint(reading.currentIdentity) : null,
        confirmedFingerprint: confirmed ? fingerprint(confirmed.identity) : null,
        confirmedAt: confirmed?.confirmedAt ?? null,
        refundsWaiting: await this.waiting.count('refunds', tx),
        payoutsWaiting: await this.waiting.count('payouts', tx),
        activeHolds: active.map(holdView),
        pendingProposal: pending ? proposalView(pending) : null,
        holds: holds.map(holdView),
        proposals: proposals.map(proposalView),
      };
    });
  }

  /** Stops new provider calls. A pending release is cancelled: whoever stops is heard. */
  async place(tx: TransactionClient, reason: string, actor: OutgoingActor): Promise<void> {
    await this.gate.lockExclusive(tx);
    const superseded = await this.supersede(tx, actor.userId);
    const active = await tx.outgoingMoneyHold.findFirst({
      where: { kind: 'MANUAL', releasedAt: null },
      select: { id: true },
    });
    if (active) {
      if (!superseded) {
        throw conflict('OUTGOING_HOLD_ALREADY_ACTIVE', 'Outgoing money is already held by hand.');
      }
      await this.record(tx, actor, 'payments.outgoing_release_superseded', active.id);
      return;
    }
    const hold = await tx.outgoingMoneyHold.create({
      data: { kind: 'MANUAL', reason: reason.trim(), placedBy: actor.userId },
    });
    await this.record(tx, actor, 'payments.outgoing_held', hold.id);
  }

  async proposeRelease(tx: TransactionClient, evidence: string, actor: OutgoingActor) {
    await this.gate.lockExclusive(tx);
    const reading = await this.readOrRefuse(tx);
    if (reading.causes.length === 0) {
      throw conflict('OUTGOING_NOT_HELD', 'Outgoing money is not held.');
    }
    const pending = await tx.outgoingMoneyReleaseProposal.findFirst({ where: { decision: null } });
    if (pending) {
      // One made for another database (it came with a restore) is dead: replace it.
      if (pending.identity === reading.currentIdentity) {
        throw conflict('OUTGOING_RELEASE_PENDING', 'A release already waits for a second person.');
      }
      await this.supersede(tx, actor.userId);
    }
    const proposal = await tx.outgoingMoneyReleaseProposal.create({
      data: {
        identity: reading.currentIdentity!,
        evidence: evidence.trim(),
        proposedBy: actor.userId,
      },
    });
    // The history also shows a hold that nobody placed by hand.
    const cause = reading.causes.find((c) => c.startsWith('DATABASE_IDENTITY'));
    if (cause) {
      const recorded = await tx.outgoingMoneyHold.count({
        where: { kind: 'DATABASE_IDENTITY', releasedAt: null },
      });
      if (recorded === 0) {
        await tx.outgoingMoneyHold.create({
          data: { kind: 'DATABASE_IDENTITY', reason: cause, placedBy: actor.userId },
        });
      }
    }
    await this.record(tx, actor, 'payments.outgoing_release_proposed', proposal.id);
  }

  /** Releases every active hold and confirms the database the proposal was made for. */
  async approve(tx: TransactionClient, proposalId: string, actor: OutgoingActor): Promise<void> {
    await this.gate.lockExclusive(tx);
    const proposal = await this.pendingForSecondPerson(tx, proposalId, actor);
    const reading = await this.readOrRefuse(tx);
    if (reading.currentIdentity !== proposal.identity) {
      throw conflict(
        'OUTGOING_IDENTITY_CHANGED',
        'The database changed since the release was proposed. Compare again and propose anew.',
      );
    }
    const now = new Date();
    await tx.outgoingMoneyReleaseProposal.update({
      where: { id: proposal.id },
      data: { decision: 'APPROVED', decidedBy: actor.userId, decidedAt: now },
    });
    await tx.outgoingMoneyHold.updateMany({
      where: { releasedAt: null },
      data: {
        releaseProposalId: proposal.id,
        releaseProposedBy: proposal.proposedBy,
        releaseProposedAt: proposal.proposedAt,
        releaseEvidence: proposal.evidence,
        releasedBy: actor.userId,
        releasedAt: now,
        confirmedIdentity: proposal.identity,
      },
    });
    await tx.confirmedDatabaseIdentity.create({
      data: { identity: proposal.identity, proposalId: proposal.id, confirmedBy: actor.userId },
    });
    await this.record(tx, actor, 'payments.outgoing_released', proposal.id);
  }

  async reject(
    tx: TransactionClient,
    input: { proposalId: string; note: string },
    actor: OutgoingActor,
  ): Promise<void> {
    await this.gate.lockExclusive(tx);
    const proposal = await this.pendingForSecondPerson(tx, input.proposalId, actor);
    await tx.outgoingMoneyReleaseProposal.update({
      where: { id: proposal.id },
      data: {
        decision: 'REJECTED',
        decidedBy: actor.userId,
        decidedAt: new Date(),
        decisionNote: input.note.trim(),
      },
    });
    await this.record(tx, actor, 'payments.outgoing_release_rejected', proposal.id);
  }

  private async pendingForSecondPerson(
    tx: TransactionClient,
    proposalId: string,
    actor: OutgoingActor,
  ) {
    const proposal = await tx.outgoingMoneyReleaseProposal.findFirst({
      where: { id: proposalId, decision: null },
    });
    if (!proposal) {
      throw conflict('OUTGOING_NO_PENDING_RELEASE', 'This release is no longer waiting.');
    }
    if (proposal.proposedBy === actor.userId) {
      throw new DomainError(
        'FORBIDDEN',
        'FOUR_EYES_REQUIRED',
        'A person other than the proposer decides on a release.',
      );
    }
    return proposal;
  }

  private async readOrRefuse(tx: TransactionClient) {
    try {
      return await this.gate.read(tx);
    } catch {
      throw conflict(
        'OUTGOING_STATE_UNDETERMINABLE',
        'The database identity cannot be read: nothing can be released.',
      );
    }
  }

  private async supersede(tx: TransactionClient, userId: string): Promise<boolean> {
    const done = await tx.outgoingMoneyReleaseProposal.updateMany({
      where: { decision: null },
      data: { decision: 'SUPERSEDED', decidedBy: userId, decidedAt: new Date() },
    });
    return done.count > 0;
  }

  private record(tx: TransactionClient, actor: OutgoingActor, action: string, resourceId: string) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        requestId: actor.requestId,
        action,
        resourceType: 'outgoing_money',
        resourceId,
      },
      tx,
    );
  }
}
