import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  ADDITION_MAX_MINOR,
  type AdditionRuleKind,
  MAX_GRACE_MINUTES,
  selectAdditionRule,
} from '../domain/courier-additions.js';
import {
  PAYOUT_SCOPES,
  type PayoutContext,
  type PayoutScope,
  payoutScopeId,
} from '../domain/payout-rules.js';
import { PayoutResolver } from './payout-resolver.js';
import { PayoutRulesService } from './payout-rules.service.js';

export interface AdditionRuleInput {
  kind: AdditionRuleKind;
  scope: PayoutScope;
  scopeId: string;
  /** FAILED_DELIVERY and RETURN_TRIP: the amount paid once. */
  fixedMinor?: string | null;
  /** WAITING_TIME: the amount per whole minute beyond the grace period. */
  perMinuteMinor?: string | null;
  graceMinutes?: number | null;
  capMinor?: string | null;
  validFrom?: Date;
  fixture?: boolean;
  note?: string | null;
}

export interface AdditionRuleView {
  id: string;
  marketId: string;
  kind: AdditionRuleKind;
  scope: PayoutScope;
  scopeId: string;
  version: number;
  fixedMinor: string | null;
  perMinuteMinor: string | null;
  graceMinutes: number | null;
  capMinor: string | null;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  note: string | null;
  createdAt: Date;
}

/** A rule row as the database returns it. */
export type AdditionRuleRow = Awaited<
  ReturnType<PrismaService['courierAdditionRule']['findFirstOrThrow']>
>;

interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

const MAX_BACKDATE_MS = 60_000;

/**
 * Courier addition rates (T-DELIVERY-012, D-011): waiting time, failed delivery and return trip.
 * Entered by Finance in the dashboard; no rate is approved or built in, and with no rule the
 * addition is simply not made. Values never change after creation (database trigger): a change is
 * a new version under an advisory lock; retiring sets valid_until once. Every change is audited.
 */
@Injectable()
export class CourierAdditionRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly resolver: PayoutResolver,
    private readonly payoutRules: PayoutRulesService,
  ) {}

  async create(input: AdditionRuleInput, actor: Actor): Promise<AdditionRuleView> {
    let fixedMinor: bigint | null = null;
    let perMinuteMinor: bigint | null = null;
    let capMinor: bigint | null = null;
    let graceMinutes: number | null = null;
    if (input.kind === 'WAITING_TIME') {
      if (input.fixedMinor != null) throw invalid('fixedMinor', 'not used with WAITING_TIME');
      if (input.perMinuteMinor == null)
        throw invalid('perMinuteMinor', 'required for waiting time');
      perMinuteMinor = parsePositive(input.perMinuteMinor, 'perMinuteMinor');
      if (input.graceMinutes == null) throw invalid('graceMinutes', 'required for waiting time');
      if (
        !Number.isInteger(input.graceMinutes) ||
        input.graceMinutes < 0 ||
        input.graceMinutes > MAX_GRACE_MINUTES
      ) {
        throw invalid('graceMinutes', `a whole number from 0 to ${MAX_GRACE_MINUTES}`);
      }
      graceMinutes = input.graceMinutes;
      if (input.capMinor != null) capMinor = parsePositive(input.capMinor, 'capMinor');
    } else {
      if (input.fixedMinor == null) throw invalid('fixedMinor', `required for ${input.kind}`);
      fixedMinor = parsePositive(input.fixedMinor, 'fixedMinor');
      if (input.perMinuteMinor != null || input.capMinor != null || input.graceMinutes != null) {
        throw invalid('kind', `${input.kind} takes only fixedMinor`);
      }
    }
    if (input.fixture && !this.resolver.allowFixtures) {
      throw new DomainError(
        'RULE_VIOLATION',
        'PAYOUT_FIXTURE_NOT_ALLOWED',
        'Development fixture rules cannot be created in production.',
      );
    }
    const now = Date.now();
    const validFrom = input.validFrom ?? new Date(now);
    if (validFrom.getTime() < now - MAX_BACKDATE_MS) {
      throw invalid('validFrom', 'cannot start in the past (history must not change)');
    }
    return this.prisma.$transaction(async (tx) => {
      const marketId = await this.payoutRules.marketOfScope(tx, input.scope, input.scopeId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`courier_addition_rules:${input.kind}:${input.scope}:${input.scopeId}`}))`;
      const latest = await tx.courierAdditionRule.aggregate({
        where: { kind: input.kind, scope: input.scope, scopeId: input.scopeId },
        _max: { version: true },
      });
      const version = (latest._max.version ?? 0) + 1;
      const row = await tx.courierAdditionRule.create({
        data: {
          marketId,
          kind: input.kind,
          scope: input.scope,
          scopeId: input.scopeId,
          version,
          fixedMinor,
          perMinuteMinor,
          graceMinutes,
          capMinor,
          validFrom,
          fixture: input.fixture ?? false,
          note: input.note?.trim() || null,
          createdBy: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'delivery.addition_rule_created', row.id, {
        kind: row.kind,
        scope: row.scope,
        scopeId: row.scopeId,
        version,
        fixedMinor: fixedMinor?.toString() ?? null,
        perMinuteMinor: perMinuteMinor?.toString() ?? null,
        graceMinutes,
        capMinor: capMinor?.toString() ?? null,
        fixture: row.fixture,
      });
      return view(row);
    });
  }

  /** Ends a rule's validity now. Idempotent for an already-retired rule (keeps its end). */
  async retire(ruleId: string, actor: Actor): Promise<AdditionRuleView> {
    return this.prisma.$transaction(async (tx) => {
      const rule = await tx.courierAdditionRule.findUnique({ where: { id: ruleId } });
      if (!rule) {
        throw new DomainError(
          'NOT_FOUND',
          'ADDITION_RULE_NOT_FOUND',
          'This courier addition rule does not exist.',
        );
      }
      if (rule.validUntil) return view(rule);
      const now = new Date();
      const end = rule.validFrom > now ? new Date(rule.validFrom.getTime() + 1) : now;
      const row = await tx.courierAdditionRule.update({
        where: { id: ruleId },
        data: { validUntil: end },
      });
      await this.record(tx, actor, 'delivery.addition_rule_retired', ruleId, {});
      return view(row);
    });
  }

  async list(marketId: string): Promise<AdditionRuleView[]> {
    const rows = await this.prisma.courierAdditionRule.findMany({
      where: { marketId },
      orderBy: [{ kind: 'asc' }, { scope: 'asc' }, { scopeId: 'asc' }, { version: 'desc' }],
    });
    return rows.map(view);
  }

  /** The rule of [kind] that applies now in [context], or null (nothing is added). */
  async resolve(
    kind: AdditionRuleKind,
    context: PayoutContext,
    db: TransactionClient = this.prisma,
  ): Promise<AdditionRuleRow | null> {
    const clock = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const at = clock[0]!.now;
    const rows = await db.courierAdditionRule.findMany({
      where: {
        kind,
        marketId: context.marketId,
        OR: PAYOUT_SCOPES.flatMap((scope) => {
          const scopeId = payoutScopeId(context, scope);
          return scopeId ? [{ scope, scopeId }] : [];
        }),
        validFrom: { lte: at },
        AND: [{ OR: [{ validUntil: null }, { validUntil: { gt: at } }] }],
      },
    });
    return selectAdditionRule(rows, kind, context, at, {
      allowFixtures: this.resolver.allowFixtures,
    });
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'courier_addition_rule',
        resourceId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

function view(row: AdditionRuleRow): AdditionRuleView {
  return {
    id: row.id,
    marketId: row.marketId,
    kind: row.kind as AdditionRuleKind,
    scope: row.scope,
    scopeId: row.scopeId,
    version: row.version,
    fixedMinor: row.fixedMinor?.toString() ?? null,
    perMinuteMinor: row.perMinuteMinor?.toString() ?? null,
    graceMinutes: row.graceMinutes,
    capMinor: row.capMinor?.toString() ?? null,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    fixture: row.fixture,
    note: row.note,
    createdAt: row.createdAt,
  };
}

function parsePositive(value: string, field: string): bigint {
  if (!/^[1-9][0-9]{0,15}$/.test(value))
    throw invalid(field, 'digits only, above zero (minor units)');
  const minor = BigInt(value);
  if (minor > ADDITION_MAX_MINOR) throw invalid(field, 'at most 10^15');
  return minor;
}

function invalid(field: string, issue: string): DomainError {
  return new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Some fields are not valid.', [
    { field, issue },
  ]);
}
