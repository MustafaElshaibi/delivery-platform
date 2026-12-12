import { createHash } from 'node:crypto';
import type { Side } from './statement.js';

export interface HashedLine {
  lineNo: number;
  lineType: 'ENTRY' | 'BROUGHT_FORWARD';
  ledgerEntryId: string | null;
  accountCode: string;
  side: Side;
  amountMinor: bigint;
  carriedFromStatementId: string | null;
}

/**
 * SHA-256 over the canonical lines (settlement-lifecycle §4.2 step 7). Approval is bound to it.
 * The order of the input does not matter: lines are hashed by line number.
 */
export function contentHash(lines: readonly HashedLine[]): string {
  const canonical = [...lines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => [
      l.lineNo,
      l.lineType,
      l.ledgerEntryId,
      l.accountCode,
      l.side,
      l.amountMinor.toString(),
      l.carriedFromStatementId,
    ]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
