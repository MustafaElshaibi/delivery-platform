import type { TransactionClient } from '../../../platform/database/prisma.service.js';

export type PayoutCaseKind =
  | 'UNKNOWN_OUTCOME'
  | 'PROCESSING_STALE'
  | 'AMOUNT_MISMATCH'
  | 'NOT_FOUND_PROPOSED'
  | 'RETURN_REPORTED'
  | 'CONTRADICTORY_EVIDENCE';

/** The kinds a status read can answer; the others wait for a person. */
export const CHECKABLE: readonly PayoutCaseKind[] = ['UNKNOWN_OUTCOME', 'PROCESSING_STALE'];

export interface OpenCaseInput {
  payoutId: string;
  kind: PayoutCaseKind;
  /** When the job first looks (checkable kinds only). */
  nextCheckAt?: Date;
  proposedBy?: string;
  proposedAt?: Date;
  evidenceReference?: string;
  observedAmountMinor?: bigint;
  observedCurrency?: string;
}

/**
 * Opens a case unless one of this kind is open for the payout already (the partial unique index
 * decides, so two writers cannot both open one). Returns true when this call opened it.
 */
export async function openPayoutCase(
  tx: TransactionClient,
  input: OpenCaseInput,
): Promise<boolean> {
  const created = await tx.settlementPayoutCase.createMany({
    data: [
      {
        payoutId: input.payoutId,
        kind: input.kind,
        nextCheckAt: input.nextCheckAt,
        proposedBy: input.proposedBy,
        proposedAt: input.proposedAt,
        evidenceReference: input.evidenceReference,
        observedAmountMinor: input.observedAmountMinor,
        observedCurrency: input.observedCurrency,
      },
    ],
    skipDuplicates: true,
  });
  return created.count === 1;
}
