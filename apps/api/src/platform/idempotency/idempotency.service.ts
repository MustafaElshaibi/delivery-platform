import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService, type TransactionClient } from '../database/prisma.service.js';
import { ApiError } from '../http/api-error.js';
import { ErrorCode } from '../http/error-codes.js';

/** Records are kept for replay for this long (TR-A21). */
/** D-023: ordinary idempotency responses are kept 72 h (financial duplicates are blocked by the ledger). */
export const IDEMPOTENCY_TTL_MS = 72 * 3600_000;
/** An IN_PROGRESS record whose owner crashed may be taken over after this lease. */
export const IDEMPOTENCY_LEASE_MS = 60_000;

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;

export interface IdempotencyRequest {
  /** Acting principal, e.g. `user:<uuid>`. Keys never collide across principals. */
  scope: string;
  /**
   * METHOD + concrete path INCLUDING resource identifiers, e.g. `POST /api/v1/orders/<id>/cancel`,
   * so one key can never be replayed against a different resource.
   */
  operation: string;
  key: string;
  requestHash: string;
}

export type IdempotencyBegin =
  | { kind: 'started'; recordId: string; leaseToken: string }
  | { kind: 'replay'; status: number; body: unknown };

export interface IdempotentResult<T> {
  status: number;
  body: T;
}

/**
 * Idempotency-Key semantics (plan §11.1, TR-A21, revised session 2):
 * - first request → `started`; same key + same body after completion → `replay`;
 *   same key + different body → 422 IDEMPOTENCY_KEY_REUSED; still running → 409.
 * - Completion is FENCED by a lease token and is written in the SAME transaction as the business
 *   change ({@link execute}): if the lease expired and another request took over, the stale
 *   request's completion matches no row and its whole business transaction rolls back. So a
 *   crash before commit leaves nothing; a crash after commit leaves a COMPLETED record to replay.
 * - Never use for endpoints whose responses contain secrets (tokens, OTPs): the response body is
 *   stored for replay.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `work` exactly once per (scope, operation, key) and returns its result, or the stored
   * result on replay. `work` receives the transaction in which the completion is recorded and
   * MUST perform all its business writes through it.
   */
  async execute<T>(
    request: IdempotencyRequest,
    work: (tx: TransactionClient) => Promise<IdempotentResult<T>>,
    /** For work that waits on row locks longer than the defaults allow. */
    transaction?: { maxWait?: number; timeout?: number },
  ): Promise<IdempotentResult<T> & { replayed: boolean }> {
    const begun = await this.begin(request);
    if (begun.kind === 'replay') {
      return { status: begun.status, body: begun.body as T, replayed: true };
    }
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const outcome = await work(tx);
        await this.complete(begun.recordId, begun.leaseToken, outcome.status, outcome.body, tx);
        return outcome;
      }, transaction);
      return { ...result, replayed: false };
    } catch (error) {
      await this.release(begun.recordId, begun.leaseToken);
      throw error;
    }
  }

  async begin(request: IdempotencyRequest): Promise<IdempotencyBegin> {
    if (!KEY_PATTERN.test(request.key)) {
      throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
        { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
      ]);
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const now = Date.now();
      const inserted = await this.prisma.idempotencyRecord.createMany({
        data: [
          {
            scope: request.scope,
            operation: request.operation,
            key: request.key,
            requestHash: request.requestHash,
            lockedUntil: new Date(now + IDEMPOTENCY_LEASE_MS),
            expiresAt: new Date(now + IDEMPOTENCY_TTL_MS),
          },
        ],
        skipDuplicates: true,
      });

      const record = await this.prisma.idempotencyRecord.findUniqueOrThrow({
        where: {
          scope_operation_key: {
            scope: request.scope,
            operation: request.operation,
            key: request.key,
          },
        },
      });

      if (inserted.count === 1) {
        return { kind: 'started', recordId: record.id, leaseToken: record.leaseToken };
      }

      if (record.expiresAt.getTime() <= now) {
        await this.prisma.idempotencyRecord.deleteMany({
          where: { id: record.id, expiresAt: { lte: new Date(now) } },
        });
        continue;
      }

      if (record.requestHash !== request.requestHash) {
        throw new ApiError(
          422,
          ErrorCode.IDEMPOTENCY_KEY_REUSED,
          'This Idempotency-Key was already used with a different request.',
        );
      }

      if (record.status === 'COMPLETED') {
        return { kind: 'replay', status: record.responseStatus ?? 200, body: record.responseBody };
      }

      // IN_PROGRESS: take over only if the previous owner's lease expired; rotate the fencing
      // token so the previous owner can no longer complete.
      const leaseToken = randomUUID();
      const takeover = await this.prisma.idempotencyRecord.updateMany({
        where: { id: record.id, status: 'IN_PROGRESS', lockedUntil: { lt: new Date(now) } },
        data: { lockedUntil: new Date(now + IDEMPOTENCY_LEASE_MS), leaseToken },
      });
      if (takeover.count === 1) {
        return { kind: 'started', recordId: record.id, leaseToken };
      }
      throw new ApiError(
        409,
        ErrorCode.IDEMPOTENCY_IN_PROGRESS,
        'A request with this Idempotency-Key is still being processed.',
      );
    }

    throw new ApiError(
      409,
      ErrorCode.IDEMPOTENCY_IN_PROGRESS,
      'A request with this Idempotency-Key is still being processed.',
    );
  }

  /**
   * Stores the final response, fenced by `leaseToken`. Throws IDEMPOTENCY_IN_PROGRESS when the
   * lease was lost — inside {@link execute} this rolls back the business transaction.
   */
  async complete(
    recordId: string,
    leaseToken: string,
    responseStatus: number,
    responseBody: unknown,
    tx?: TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const updated = await client.idempotencyRecord.updateMany({
      where: { id: recordId, leaseToken, status: 'IN_PROGRESS' },
      data: {
        status: 'COMPLETED',
        responseStatus,
        responseBody: (responseBody ?? null) as object,
      },
    });
    if (updated.count !== 1) {
      throw new ApiError(
        409,
        ErrorCode.IDEMPOTENCY_IN_PROGRESS,
        'The idempotency lease expired and another request took over; retry with the same key.',
      );
    }
  }

  /** Releases the key after a failed attempt so the client can safely retry (fenced). */
  async release(recordId: string, leaseToken: string): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({
      where: { id: recordId, leaseToken, status: 'IN_PROGRESS' },
    });
  }
}
