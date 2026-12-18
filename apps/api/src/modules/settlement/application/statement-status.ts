import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { derivedStatementStatus, type PayoutStatus, statusPath } from '../domain/payout.js';
import type { StatementStatus } from '../domain/statement.js';

/** Statuses a payout or collection can move a statement between. Others are final or earlier. */
const DERIVABLE: readonly StatementStatus[] = [
  'APPROVED',
  'PAYOUT_PROCESSING',
  'PARTIALLY_PAID',
  'PAYOUT_FAILED',
  'PAYOUT_UNKNOWN',
];

/**
 * Sets each statement's status from its counters and payouts (settlement-lifecycle §4.1), after a
 * payout or collection changed, in the same transaction. The statements must already be locked.
 */
export async function rederiveStatements(
  tx: TransactionClient,
  statementIds: readonly string[],
): Promise<void> {
  const statements = await tx.settlementStatement.findMany({
    where: { id: { in: [...statementIds] } },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      status: true,
      payableMinor: true,
      receivableMinor: true,
      paidMinor: true,
      collectedMinor: true,
      allocations: {
        select: { payout: { select: { status: true } } },
        orderBy: [{ payout: { createdAt: 'asc' } }, { payoutId: 'asc' }],
      },
    },
  });
  for (const s of statements) {
    const current = s.status as StatementStatus;
    if (!DERIVABLE.includes(current)) continue;
    const target = derivedStatementStatus({
      payableMinor: s.payableMinor,
      receivableMinor: s.receivableMinor,
      paidMinor: s.paidMinor,
      collectedMinor: s.collectedMinor,
      payouts: s.allocations.map((a) => a.payout.status as PayoutStatus),
    });
    for (const status of statusPath(current, target)) {
      await tx.settlementStatement.updateMany({
        where: { id: s.id },
        data: { status, version: { increment: 1 } },
      });
    }
  }
}
