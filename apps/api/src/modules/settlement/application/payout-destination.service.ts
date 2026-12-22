import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keyRing } from '../../../common/security/key-rings.js';
import { encryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { type DestinationDetails, maskedDetails, normaliseDetails } from '../domain/destination.js';
import type { PartyType } from '../domain/statement.js';
import { type Actor, fourEyesRequired } from './settlement-actor.js';
import { reasonOf } from './statement-lock.js';

export interface ProposeDestinationInput {
  partyType: PartyType;
  partyId: string;
  marketId: string;
  method: 'BANK_TRANSFER' | 'CASH' | 'PROVIDER';
  details: DestinationDetails;
}

interface Slot {
  partyType: string;
  partyId: string;
  marketId: string;
  method: string;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'PAYOUT_DESTINATION_NOT_FOUND', 'Payout destination not found.');

const wrongState = (message: string) =>
  new DomainError('CONFLICT', 'PAYOUT_DESTINATION_STATE', message);

/**
 * Where parties are paid (settlement-lifecycle §5.5). A destination is proposed by one person and
 * verified by another; verifying a new version retires the previous one. Payouts are not touched
 * here: they re-check the destination at their next step (§5.1). Details are encrypted and only
 * the mask is ever read back.
 */
@Injectable()
export class PayoutDestinationService {
  constructor(
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async propose(
    tx: TransactionClient,
    input: ProposeDestinationInput,
    actor: Actor,
  ): Promise<string> {
    const ring = keyRing(this.env, 'payout-details');
    if (!ring) {
      throw new DomainError(
        'UNAVAILABLE',
        'PAYOUT_DETAILS_KEY_MISSING',
        'Payout details cannot be stored on this server.',
      );
    }
    const normalised = normaliseDetails(input.method, input.details);
    if ('problems' in normalised) {
      throw new DomainError(
        'INVALID_INPUT',
        'PAYOUT_DESTINATION_INVALID',
        'The destination details are not valid.',
        normalised.problems,
      );
    }
    const market = await tx.market.findUnique({
      where: { id: input.marketId },
      select: { currencyCode: true },
    });
    if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    await this.lockSlot(tx, input);
    const latest = await tx.payoutDestination.aggregate({
      where: {
        partyType: input.partyType,
        partyId: input.partyId,
        marketId: input.marketId,
        method: input.method,
      },
      _max: { version: true },
    });
    const created = await tx.payoutDestination.create({
      data: {
        partyType: input.partyType,
        partyId: input.partyId,
        marketId: input.marketId,
        currency: market.currencyCode,
        method: input.method,
        version: (latest._max.version ?? 0) + 1,
        encryptedDetails: encryptSecret(ring, JSON.stringify(normalised.details)),
        maskedDetails: maskedDetails(input.method, normalised.details),
        proposedBy: actor.userId,
      },
      select: { id: true },
    });
    await this.record(tx, actor, created.id, 'settlement.destination_proposed', {
      partyId: input.partyId,
      method: input.method,
    });
    return created.id;
  }

  /** PENDING_VERIFICATION → VERIFIED by a second person; the previous version is retired. */
  async verify(tx: TransactionClient, destinationId: string, actor: Actor): Promise<void> {
    const found = await this.locked(tx, destinationId);
    if (found.status !== 'PENDING_VERIFICATION') {
      throw wrongState('Only a destination awaiting verification can be verified.');
    }
    if (found.proposedBy === actor.userId) {
      throw fourEyesRequired('A different person must verify this destination.');
    }
    await tx.payoutDestination.updateMany({
      where: {
        partyType: found.partyType,
        partyId: found.partyId,
        marketId: found.marketId,
        method: found.method,
        status: 'VERIFIED',
      },
      data: {
        status: 'RETIRED',
        closedBy: actor.userId,
        closedAt: new Date(),
        closeReason: `replaced by version ${found.version}`,
      },
    });
    await tx.payoutDestination.update({
      where: { id: destinationId },
      data: { status: 'VERIFIED', verifiedBy: actor.userId, verifiedAt: new Date() },
      select: { id: true },
    });
    await this.record(tx, actor, destinationId, 'settlement.destination_verified');
  }

  async reject(
    tx: TransactionClient,
    destinationId: string,
    reason: string,
    actor: Actor,
  ): Promise<void> {
    await this.close(tx, destinationId, 'REJECTED', ['PENDING_VERIFICATION'], reason, actor);
  }

  async retire(
    tx: TransactionClient,
    destinationId: string,
    reason: string,
    actor: Actor,
  ): Promise<void> {
    const from = ['PENDING_VERIFICATION', 'VERIFIED'];
    await this.close(tx, destinationId, 'RETIRED', from, reason, actor);
  }

  private async close(
    tx: TransactionClient,
    destinationId: string,
    status: 'REJECTED' | 'RETIRED',
    from: string[],
    reason: string,
    actor: Actor,
  ): Promise<void> {
    const closeReason = reasonOf(reason);
    const found = await this.locked(tx, destinationId);
    if (!from.includes(found.status)) throw wrongState(`This destination is ${found.status}.`);
    await tx.payoutDestination.update({
      where: { id: destinationId },
      data: { status, closedBy: actor.userId, closedAt: new Date(), closeReason },
      select: { id: true },
    });
    await this.record(tx, actor, destinationId, `settlement.destination_${status.toLowerCase()}`, {
      reason: closeReason,
    });
  }

  /** Every change of one (party, market, method) slot is serialised. Payouts only read a row. */
  private async lockSlot(tx: TransactionClient, slot: Slot): Promise<void> {
    const key = `payout-destination:${slot.partyType}:${slot.partyId}:${slot.marketId}:${slot.method}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
  }

  private async locked(tx: TransactionClient, id: string) {
    const select = {
      partyType: true,
      partyId: true,
      marketId: true,
      method: true,
      status: true,
      version: true,
      proposedBy: true,
    } as const;
    const slot = await tx.payoutDestination.findUnique({ where: { id }, select });
    if (!slot) throw notFound();
    await this.lockSlot(tx, slot);
    return tx.payoutDestination.findUniqueOrThrow({ where: { id }, select });
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    destinationId: string,
    action: string,
    metadata?: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'payout_destination',
        resourceId: destinationId,
        requestId: actor.requestId,
        metadata,
      },
      tx,
    );
  }
}
