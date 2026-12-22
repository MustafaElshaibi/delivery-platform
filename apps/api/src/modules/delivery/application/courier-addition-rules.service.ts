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
  type AdditionScope,
  MAX_GRACE_MINUTES,
} from '../domain/courier-additions.js';
import type { AdditionRuleRow } from './addition-rates.js';
import { PayoutResolver } from './payout-resolver.js';
import { PayoutRulesService } from './payout-rules.service.js';
import { assertNotOwnPay, merchantCourierNotPaid } from './courier-additions.service.js';

export interface AdditionRuleInput {
  kind: AdditionRuleKind;
  scope: AdditionScope;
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
  /** COURIER rates only, and required there: why this courier has a rate of their own. */
  reason?: string | null;
}

export interface AdditionRuleView {
  id: string;
  marketId: string;
  kind: AdditionRuleKind;
  scope: AdditionScope;
  scopeId: string;
  version: number;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  reason: string | null;
  proposedBy: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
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
 * A rate for one courier (scope COURIER) needs a reason and a second person: it starts as
 * PROPOSED and applies from the moment someone else approves it.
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
    const personal = input.scope === 'COURIER';
    const reason = input.reason?.trim() || null;
    if (personal && (!reason || reason.length < 3)) {
      throw invalid('reason', 'required for a courier rate (at least 3 characters)');
    }
    if (!personal && reason) throw invalid('reason', 'only for a courier rate');
    if (personal && input.validFrom) {
      throw invalid('validFrom', 'a courier rate starts when it is approved');
    }
    if (personal) assertNotOwnPay(actor.principal.userId, input.scopeId);
    const now = Date.now();
    const validFrom = input.validFrom ?? new Date(now);
    if (validFrom.getTime() < now - MAX_BACKDATE_MS) {
      throw invalid('validFrom', 'cannot start in the past (history must not change)');
    }
    return this.prisma.$transaction(async (tx) => {
      const marketId =
        input.scope === 'COURIER'
          ? await this.marketOfCourier(tx, input.scopeId)
          : await this.payoutRules.marketOfScope(tx, input.scope, input.scopeId);
      await lockVersions(tx, input.kind, input.scope, input.scopeId);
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
          // A courier rate takes the database clock; approval moves it to the approval time.
          validFrom: personal ? undefined : validFrom,
          status: personal ? 'PROPOSED' : 'APPROVED',
          reason,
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
        status: row.status,
        reason,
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
      // Ending one's own rate raises one's pay when the general rate is higher.
      if (rule.scope === 'COURIER') assertNotOwnPay(actor.principal.userId, rule.scopeId);
      if (rule.status !== 'APPROVED') {
        throw new DomainError(
          'CONFLICT',
          'ADDITION_RULE_NOT_APPROVED',
          'Only an approved rate can be ended. Reject a proposed one instead.',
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

  /** A second person approves or rejects a proposed courier rate; the decision is final. */
  async decide(
    ruleId: string,
    status: 'APPROVED' | 'REJECTED',
    note: string | undefined,
    actor: Actor,
  ): Promise<AdditionRuleView> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.courierAdditionRule.findUnique({ where: { id: ruleId } });
      if (!before || before.scope !== 'COURIER') {
        throw new DomainError(
          'NOT_FOUND',
          'ADDITION_RULE_NOT_FOUND',
          'This courier rate proposal does not exist.',
        );
      }
      assertNotOwnPay(actor.principal.userId, before.scopeId);
      if (before.createdBy === actor.principal.userId) {
        throw new DomainError(
          'FORBIDDEN',
          'FOUR_EYES_REQUIRED',
          'A different person must decide your proposal.',
        );
      }
      if (status === 'APPROVED') {
        // Selection takes the highest version, so an older one approved now would never apply.
        await lockVersions(tx, before.kind, before.scope, before.scopeId);
        const newer = await tx.courierAdditionRule.count({
          where: {
            kind: before.kind,
            scope: before.scope,
            scopeId: before.scopeId,
            version: { gt: before.version },
            status: 'APPROVED',
            OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
          },
        });
        if (newer > 0) {
          throw new DomainError(
            'CONFLICT',
            'ADDITION_RULE_SUPERSEDED',
            'A newer version of this rate is already approved. Reject this one instead.',
          );
        }
      }
      const note_ = note?.trim() || null;
      const changed = await tx.$executeRaw`
        UPDATE courier_addition_rules
           SET status = ${status}::"CourierAdditionStatus",
               decided_by = ${actor.principal.userId}::uuid, decided_at = now(),
               decision_note = ${note_},
               valid_from = CASE WHEN ${status} = 'APPROVED'
                                 THEN GREATEST(valid_from, now()) ELSE valid_from END
         WHERE id = ${ruleId}::uuid AND status = 'PROPOSED'`;
      if (changed !== 1) {
        throw new DomainError(
          'CONFLICT',
          'ADDITION_RULE_ALREADY_DECIDED',
          'This courier rate proposal is already decided.',
        );
      }
      await this.record(
        tx,
        actor,
        status === 'APPROVED'
          ? 'delivery.addition_rule_approved'
          : 'delivery.addition_rule_rejected',
        ruleId,
        { courierId: before.scopeId, kind: before.kind, decisionNote: note_ },
      );
      return view(await tx.courierAdditionRule.findUniqueOrThrow({ where: { id: ruleId } }));
    });
  }

  private async marketOfCourier(tx: TransactionClient, courierId: string): Promise<string> {
    const courier = await tx.courierProfile.findUnique({
      where: { userId: courierId },
      select: { marketId: true, kind: true },
    });
    if (!courier) {
      throw new DomainError('NOT_FOUND', 'COURIER_NOT_FOUND', 'This courier does not exist.', [
        { field: 'scopeId', issue: 'no courier with this id' },
      ]);
    }
    if (courier.kind === 'MERCHANT') throw merchantCourierNotPaid();
    return courier.marketId;
  }

  async list(marketId: string): Promise<AdditionRuleView[]> {
    const rows = await this.prisma.courierAdditionRule.findMany({
      where: { marketId },
      orderBy: [{ kind: 'asc' }, { scope: 'asc' }, { scopeId: 'asc' }, { version: 'desc' }],
    });
    return rows.map(view);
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

/** Orders creating and approving versions of one rate. */
function lockVersions(tx: TransactionClient, kind: string, scope: string, scopeId: string) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`courier_addition_rules:${kind}:${scope}:${scopeId}`}))`;
}

function view(row: AdditionRuleRow): AdditionRuleView {
  return {
    id: row.id,
    marketId: row.marketId,
    kind: row.kind as AdditionRuleKind,
    scope: row.scope,
    scopeId: row.scopeId,
    version: row.version,
    status: row.status,
    reason: row.reason,
    proposedBy: row.createdBy,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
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
