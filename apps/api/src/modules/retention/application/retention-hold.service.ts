import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import type { RetentionCategory } from '../../../platform/retention/retention-targets.js';
import { HOLDS_LOCK } from './retention.service.js';

export const HOLD_SCOPES = ['PLATFORM', 'COUNTRY', 'MARKET', 'USER'] as const;
export type HoldScope = (typeof HOLD_SCOPES)[number];

export interface PlaceHold {
  category?: RetentionCategory | null;
  scope: HoldScope;
  countryCode?: string;
  marketId?: string;
  userId?: string;
  reason: string;
}

interface Actor {
  userId: string;
  requestId?: string | null;
}

const SUBJECT_FIELD = {
  PLATFORM: null,
  COUNTRY: 'countryCode',
  MARKET: 'marketId',
  USER: 'userId',
} as const;

/** Legal holds (D-023): placed and released by authorised staff, audited, never deleted. */
@Injectable()
export class RetentionHoldService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  list(limit = 200) {
    return this.prisma.retentionHold.findMany({
      // Active holds first, then the most recently released.
      orderBy: [{ releasedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: limit,
    });
  }

  async place(actor: Actor, input: PlaceHold) {
    const field = SUBJECT_FIELD[input.scope];
    const given = (['countryCode', 'marketId', 'userId'] as const).filter((f) => input[f]);
    if (given.length !== (field ? 1 : 0) || (field && given[0] !== field)) {
      throw new DomainError(
        'INVALID_INPUT',
        'HOLD_SUBJECT_INVALID',
        'Name exactly the subject of the chosen scope.',
      );
    }
    const reason = this.reason(input.reason);
    return this.locked(async (tx) => {
      await this.assertSubject(tx, input);
      const hold = await tx.retentionHold.create({
        data: {
          category: input.category ?? null,
          scope: input.scope,
          countryCode: input.countryCode ?? null,
          marketId: input.marketId ?? null,
          userId: input.userId ?? null,
          reason,
          createdBy: actor.userId,
        },
      });
      await this.record(tx, actor, 'retention.hold_placed', hold.id, {
        category: hold.category,
        scope: hold.scope,
        reason,
      });
      return hold;
    });
  }

  async release(actor: Actor, id: string, releaseReason: string) {
    const reason = this.reason(releaseReason);
    return this.locked(async (tx) => {
      const { count } = await tx.retentionHold.updateMany({
        where: { id, releasedAt: null },
        data: { releasedAt: new Date(), releasedBy: actor.userId, releaseReason: reason },
      });
      const hold = await tx.retentionHold.findUnique({ where: { id } });
      if (!hold) throw new DomainError('NOT_FOUND', 'HOLD_NOT_FOUND', 'Legal hold not found.');
      if (count === 0) {
        throw new DomainError(
          'CONFLICT',
          'HOLD_ALREADY_RELEASED',
          'This hold is already released.',
        );
      }
      await this.record(tx, actor, 'retention.hold_released', id, { reason });
      return hold;
    });
  }

  private locked<T>(work: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      // Waits for purge batches in flight (they hold the lock shared).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${HOLDS_LOCK}))`;
      return work(tx);
    });
  }

  private reason(raw: string): string {
    const reason = raw.trim();
    if (reason.length < 3) {
      throw new DomainError(
        'INVALID_INPUT',
        'REASON_REQUIRED',
        'Enter a reason (at least 3 characters).',
      );
    }
    return reason;
  }

  private async assertSubject(tx: TransactionClient, input: PlaceHold): Promise<void> {
    let found: unknown[] = [true];
    if (input.countryCode) {
      found = await tx.$queryRaw`SELECT 1 FROM countries WHERE code = ${input.countryCode}`;
    } else if (input.marketId) {
      found = await tx.$queryRaw`SELECT 1 FROM markets WHERE id = ${input.marketId}::uuid`;
    } else if (input.userId) {
      found = await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${input.userId}::uuid`;
    }
    if (found.length === 0) {
      throw new DomainError(
        'NOT_FOUND',
        'HOLD_SUBJECT_NOT_FOUND',
        'The held subject was not found.',
      );
    }
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    id: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'retention_hold',
        resourceId: id,
        requestId: actor.requestId,
        metadata,
      },
      tx,
    );
  }
}
