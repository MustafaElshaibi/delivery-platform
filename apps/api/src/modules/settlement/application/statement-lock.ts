import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/**
 * The one lock order for a party's statements (settlement-lifecycle §7.1): the party advisory lock,
 * then statement rows by id ascending. The builder, void, submit, return and approval all use it.
 */
export async function lockParty(
  tx: TransactionClient,
  stream: string,
  partyId: string,
  marketId: string,
): Promise<void> {
  const key = `settlement:${stream}:${partyId}:${marketId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

export async function lockStatements(tx: TransactionClient, ids: readonly string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT id::text FROM settlement_statements WHERE id = ANY(${[...ids]}::uuid[])
    ORDER BY id FOR UPDATE`;
}

export const statementNotFound = () =>
  new DomainError('NOT_FOUND', 'SETTLEMENT_STATEMENT_NOT_FOUND', 'Statement not found.');

/** An action is bound to the version and content hash the caller read. */
export function assertUnchanged(
  current: { version: number; contentHash: string },
  expected: { expectedVersion: number; expectedHash: string },
): void {
  if (current.version !== expected.expectedVersion) {
    throw new DomainError(
      'CONFLICT',
      'SETTLEMENT_VERSION_CONFLICT',
      'The statement changed since it was read.',
    );
  }
  if (current.contentHash !== expected.expectedHash) {
    throw new DomainError(
      'CONFLICT',
      'SETTLEMENT_HASH_MISMATCH',
      'The statement content differs from what was read.',
    );
  }
}

export function reasonOf(value: string): string {
  const reason = value.trim();
  if (reason.length < 3 || reason.length > 500) {
    throw new DomainError('INVALID_INPUT', 'SETTLEMENT_REASON_REQUIRED', 'A reason is required.', [
      { field: 'reason', issue: '3–500 characters' },
    ]);
  }
  return reason;
}
