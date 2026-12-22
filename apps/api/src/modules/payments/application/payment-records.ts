import type { TransactionClient } from '../../../platform/database/prisma.service.js';

export type TransitionSubject = 'PAYMENT' | 'ATTEMPT' | 'REFUND' | 'REFUND_REQUEST' | 'CASE';
export type TransitionSource = 'API' | 'WEBHOOK' | 'SYNC' | 'RECONCILIATION' | 'SYSTEM' | 'ADMIN';

export interface TransitionRecord {
  subjectType: TransitionSubject;
  subjectId: string;
  paymentId: string;
  from: string | null;
  to: string;
  actor: { type: 'USER' | 'SYSTEM' | 'PROVIDER'; id?: string | null };
  source: TransitionSource;
  reasonCode: string;
  providerEventId?: string | null;
  note?: string | null;
  requestId?: string | null;
}

/** Appends one row of the append-only payment history (ADR-0036 §3.3). */
export async function recordTransition(tx: TransactionClient, t: TransitionRecord): Promise<void> {
  await tx.paymentTransition.create({
    data: {
      subjectType: t.subjectType,
      subjectId: t.subjectId,
      paymentId: t.paymentId,
      fromStatus: t.from,
      toStatus: t.to,
      actorType: t.actor.type,
      actorId: t.actor.id ?? null,
      source: t.source,
      reasonCode: t.reasonCode,
      providerEventId: t.providerEventId ?? null,
      note: t.note ?? null,
      requestId: t.requestId ?? null,
    },
  });
}

export type CaseKind =
  | 'REFUND_PENDING_S4'
  | 'ATTEMPT_CREATE_UNKNOWN'
  | 'ATTEMPT_UNKNOWN'
  | 'UNAPPLIED_CAPTURE'
  | 'AMOUNT_MISMATCH'
  | 'STATE_CONFLICT'
  | 'FEE_CURRENCY_MISMATCH'
  | 'FEE_NOT_REPORTED'
  | 'REFUND_UNKNOWN'
  | 'REFUND_FAILED'
  | 'REFUND_FAILED_AFTER_SUCCESS';

/** One sanitized evidence entry: ids, codes and amounts only (no names, URLs or card data). */
export interface CaseEvidence {
  type: string;
  /** Provider reference used to de-duplicate repeated reports of the same object. */
  ref?: string | null;
  amountMinor?: string;
  currency?: string;
  reason?: string;
  /** The value already held, when the report disagrees with it. */
  recordedAmountMinor?: string;
  recordedCurrency?: string;
}

/**
 * Records a reconciliation case, or appends to the open one (ADR-0036 §3.7): one open case per
 * (kind, subject). A single INSERT … ON CONFLICT never raises, so a case never aborts the
 * business transaction that opens it (a caught SQL error would poison a Postgres transaction).
 * The same provider reference is appended once only; evidence is capped at 50 entries.
 */
export async function openCase(
  tx: TransactionClient,
  c: {
    kind: CaseKind;
    /** The attempt, or (with `refundId`) the attempt the refund belongs to. */
    attemptId: string;
    /** Makes the refund the case's subject (REFUND_UNKNOWN, REFUND_FAILED, …). */
    refundId?: string;
    paymentId: string;
    providerConfigId: string | null;
    status: 'OPEN' | 'ESCALATED';
    evidence: CaseEvidence;
  },
): Promise<void> {
  const subjectType = c.refundId ? 'REFUND' : 'ATTEMPT';
  const subjectId = c.refundId ?? c.attemptId;
  const entry = JSON.stringify([{ ...c.evidence, at: new Date().toISOString() }]);
  const key = JSON.stringify([
    c.evidence.ref ? { type: c.evidence.type, ref: c.evidence.ref } : { type: c.evidence.type },
  ]);
  await tx.$executeRaw`
    INSERT INTO payment_reconciliation_cases AS pc
      (id, kind, subject_type, subject_id, payment_id, provider_config_id, status, escalated_at,
       evidence, updated_at)
    VALUES (uuidv7(), ${c.kind}, ${subjectType}, ${subjectId}::uuid, ${c.paymentId}::uuid,
            ${c.providerConfigId}::uuid, ${c.status},
            CASE WHEN ${c.status} = 'ESCALATED' THEN now() END, ${entry}::jsonb, now())
    ON CONFLICT (kind, subject_type, subject_id) WHERE status <> 'RESOLVED'
    DO UPDATE SET
      evidence = CASE
        WHEN jsonb_array_length(pc.evidence) < 50 AND NOT (pc.evidence @> ${key}::jsonb)
          THEN pc.evidence || EXCLUDED.evidence
        ELSE pc.evidence END,
      version = pc.version + 1,
      updated_at = now()`;
}

/**
 * Closes the open cases of one subject (e.g. a REFUND_UNKNOWN once the provider answered). Only
 * provider evidence or the case's own outcome may call this: it never resolves a case by guess.
 */
export async function resolveCases(
  tx: TransactionClient,
  c: {
    subjectType: 'ATTEMPT' | 'REFUND';
    subjectId: string;
    kinds: CaseKind[];
    resolution: 'PROVIDER_CONFIRMED' | 'REFUNDED' | 'INFORMATIONAL_CLOSED';
  },
): Promise<void> {
  await tx.$executeRaw`
    UPDATE payment_reconciliation_cases
       SET status = 'RESOLVED', resolution = ${c.resolution}, resolved_at = now(),
           updated_at = now(), version = version + 1
     WHERE subject_type = ${c.subjectType} AND subject_id = ${c.subjectId}::uuid
       AND kind = ANY(${c.kinds}::text[]) AND status <> 'RESOLVED'`;
}
