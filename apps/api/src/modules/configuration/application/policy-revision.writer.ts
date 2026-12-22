import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { PolicyScope } from '../domain/policy-registry.js';

export interface PolicyRevisionSubject {
  scope: PolicyScope;
  subjectId: string;
  /** The foreign-key column of the scope; null for PLATFORM. */
  column:
    | 'country_code'
    | 'market_id'
    | 'region_id'
    | 'city_id'
    | 'service_area_id'
    | 'merchant_id'
    | 'store_id'
    | 'courier_id'
    | null;
  countryCode?: string | null;
}

export interface NewPolicyRevision {
  revision: number;
  value: unknown;
  reason: string;
  /** null: written by the platform itself (a command), never by a person. */
  createdBy: string | null;
  effectiveFrom: Date | null;
  cancelsRevision: number | null;
}

/** The one insert into `policy_revisions` (ADR-0012: append-only). Callers validate and audit. */
export async function insertPolicyRevision(
  tx: TransactionClient,
  key: string,
  subject: PolicyRevisionSubject,
  row: NewPolicyRevision,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO policy_revisions
      (id, key, scope, subject_id, country_code, market_id, region_id, city_id,
       service_area_id, merchant_id, store_id, courier_id,
       revision, value, reason, created_by, effective_from, cancels_revision)
    VALUES (gen_random_uuid(), ${key}, ${subject.scope}::"PolicyScope",
            ${subject.subjectId}::uuid,
            ${subject.column === 'country_code' ? (subject.countryCode ?? null) : null},
            ${subject.column === 'market_id' ? subject.subjectId : null}::uuid,
            ${subject.column === 'region_id' ? subject.subjectId : null}::uuid,
            ${subject.column === 'city_id' ? subject.subjectId : null}::uuid,
            ${subject.column === 'service_area_id' ? subject.subjectId : null}::uuid,
            ${subject.column === 'merchant_id' ? subject.subjectId : null}::uuid,
            ${subject.column === 'store_id' ? subject.subjectId : null}::uuid,
            ${subject.column === 'courier_id' ? subject.subjectId : null}::uuid,
            ${row.revision}, ${row.value === null ? null : JSON.stringify(row.value)}::jsonb,
            ${row.reason}, ${row.createdBy}::uuid,
            ${row.effectiveFrom}::timestamptz, ${row.cancelsRevision}::int)`;
}
