import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  pickEffective,
  POLICIES,
  type PolicyContext,
  type PolicyKey,
  type PolicyScope,
  type PolicyValue,
  type ScopedValue,
  subjectIn,
} from '../domain/policy-registry.js';

export interface ResolvedPolicy<K extends PolicyKey> {
  value: PolicyValue<K> | null;
  /** Where the value comes from; null = the registry default (no revision exists). */
  source: { scope: PolicyScope; subjectId: string } | null;
}

/**
 * Effective business policies (ADR-0012). One indexed query per call, no cache: PostgreSQL is
 * the only source, and a caller that passes its transaction reads the policy consistently with
 * its own locks (the cash limit is read inside the locked acceptance transaction).
 */
@Injectable()
export class PolicyResolver {
  constructor(private readonly prisma: PrismaService) {}

  /** The effective value, or the registry default; null only when neither exists. */
  async get<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<PolicyValue<K> | null> {
    return (await this.resolve(key, ctx, db)).value;
  }

  /** Like get, for policies that always have a default (throws if one is missing). */
  async require<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<PolicyValue<K>> {
    const value = await this.get(key, ctx, db);
    if (value === null) throw new Error(`policy ${key} has no value and no default`);
    return value;
  }

  async resolve<K extends PolicyKey>(
    key: K,
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<ResolvedPolicy<K>> {
    const def = POLICIES[key];
    const latest = await this.latest(key, def.scopes, ctx, db);
    const hit = pickEffective(def.scopes, latest);
    if (!hit) {
      return { value: def.defaultValue as PolicyValue<K> | null, source: null };
    }
    // Writes are validated; parsing again guards against hand-edited rows.
    const parsed = (def.schema as { parse: (v: unknown) => unknown }).parse(hit.value);
    return {
      value: parsed as PolicyValue<K>,
      source: { scope: hit.scope, subjectId: hit.subjectId },
    };
  }

  /** Latest revision per subject named by the context, for the allowed scopes. */
  async latest(
    key: string,
    scopes: readonly PolicyScope[],
    ctx: PolicyContext,
    db: TransactionClient = this.prisma,
  ): Promise<ScopedValue[]> {
    const pairs = scopes
      .map((scope) => ({ scope, subjectId: subjectIn(scope, ctx) }))
      .filter((p): p is { scope: PolicyScope; subjectId: string } => p.subjectId !== undefined);
    if (pairs.length === 0) return [];
    const scopeList = pairs.map((p) => p.scope);
    const subjectList = pairs.map((p) => p.subjectId);
    return db.$queryRaw<ScopedValue[]>`
      SELECT DISTINCT ON (r.scope, r.subject_id)
             r.scope::text AS scope, r.subject_id AS "subjectId", r.value
        FROM policy_revisions r
        JOIN unnest(${scopeList}::text[], ${subjectList}::uuid[]) AS want(scope, subject_id)
          ON want.scope = r.scope::text AND want.subject_id = r.subject_id
       WHERE r.key = ${key}
       ORDER BY r.scope, r.subject_id, r.revision DESC`;
  }
}
