import { Injectable } from '@nestjs/common';
import { PrismaService, type TransactionClient } from '../database/prisma.service.js';
import { ApiError } from '../http/api-error.js';
import { ErrorCode } from '../http/error-codes.js';

/** Records are kept for replay for this long (TR-A21). */
export const IDEMPOTENCY_TTL_MS = 48 * 3600_000;
/** An IN_PROGRESS record whose owner crashed may be taken over after this lease. */
export const IDEMPOTENCY_LEASE_MS = 60_000;

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;

export interface IdempotencyRequest {
  /** Acting principal, e.g. `user:<uuid>`. Keys never collide across principals. */
  scope: string;
  /** METHOD + route template, e.g. `POST /api/v1/orders`. */
  operation: string;
  key: string;
  requestHash: string;
}

export type IdempotencyBegin =
  { kind: 'started'; recordId: string } | { kind: 'replay'; status: number; body: unknown };

/**
 * Idempotency-Key semantics (plan §11.1, TR-A21):
 * - first request → `started`; caller executes and calls {@link complete} (ideally in the same
 *   transaction as the business change) or {@link release} on failure;
 * - same key + same body after completion → `replay` of the stored response;
 * - same key + different body → 422 IDEMPOTENCY_KEY_REUSED;
 * - same key while the first request is still running → 409 IDEMPOTENCY_IN_PROGRESS.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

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
        return { kind: 'started', recordId: record.id };
      }

      if (record.expiresAt.getTime() <= now) {
        // Expired record: remove (only if still the same row) and retry the insert once.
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

      // IN_PROGRESS: take over only if the previous owner's lease has expired.
      const takeover = await this.prisma.idempotencyRecord.updateMany({
        where: { id: record.id, status: 'IN_PROGRESS', lockedUntil: { lt: new Date(now) } },
        data: { lockedUntil: new Date(now + IDEMPOTENCY_LEASE_MS) },
      });
      if (takeover.count === 1) {
        return { kind: 'started', recordId: record.id };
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

  /** Stores the final response. Pass the business transaction client when available. */
  async complete(
    recordId: string,
    responseStatus: number,
    responseBody: unknown,
    tx?: TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.idempotencyRecord.update({
      where: { id: recordId },
      data: {
        status: 'COMPLETED',
        responseStatus,
        responseBody: (responseBody ?? null) as object,
      },
    });
  }

  /** Releases the key after a failed attempt so the client can safely retry. */
  async release(recordId: string): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({
      where: { id: recordId, status: 'IN_PROGRESS' },
    });
  }
}
