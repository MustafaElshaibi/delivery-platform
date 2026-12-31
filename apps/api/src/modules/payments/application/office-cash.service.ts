import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { OfficeCashRecord as Row } from '../../../generated/prisma/client.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { orderedUuids } from '../../../common/ids/ordered-uuid.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { FileQueries } from '../../files/files.public.js';
import { AccountDirectory } from '../../identity/identity.public.js';
import {
  type AccountCode,
  catalogueAccount,
  CourierDirectory,
  DebtRepayments,
  LedgerService,
  lockOfficeCash,
  lockPartyBooks,
  PartyNames,
  PostingService,
} from '../../ledger/ledger.public.js';
import { cleanReason, resolvableShortage } from '../domain/cash-review.js';
import {
  assertOfficeCashAllowed,
  flowOf,
  type OfficeCashStatus,
  type OfficeCashType,
  transferLimit,
  type TransferLimitFigures,
} from '../domain/office-cash.js';
import { CASH_KINDS } from './cash-postings.service.js';
import { broughtCash, lockCourierCash, REVIEW_KINDS } from './cash-review.service.js';
import { PaymentsService } from './payments.service.js';

export interface OfficeCashActor {
  userId: string;
  requestId?: string;
}

export interface OfficeCashInput {
  type: OfficeCashType;
  marketId: string;
  reason: string;
  amountMinor?: bigint;
  countedMinor?: bigint;
  parentId?: string;
  discrepancyId?: string;
  courierId?: string;
  employeeId?: string;
  resolution?: 'LOSS' | 'EMPLOYEE_DEBT';
  direction?: 'OUT' | 'IN';
  moneyPlace?: 'OFFICE' | 'BANK';
  bankReference?: string;
  beneficiary?: string;
  evidenceFileId?: string;
}

export interface OfficeCashConfirmation {
  id: string;
  expectedVersion: number;
  /** Bank deposit only: what the bank counted and what it handed back. */
  bankReceivedMinor?: bigint;
  returnedMinor?: bigint;
  bankReference?: string;
  evidenceFileId?: string;
}

type InputField = Exclude<keyof OfficeCashInput, 'type' | 'marketId' | 'reason'>;

/** What each type takes: `required` must be given, nothing outside the two lists may be. */
const FIELDS: Record<OfficeCashType, { required: InputField[]; optional: InputField[] }> = {
  BANK_DEPOSIT: { required: ['amountMinor'], optional: ['evidenceFileId'] },
  OFFICE_COUNT: { required: ['countedMinor'], optional: ['evidenceFileId'] },
  SHORTAGE_RESOLUTION: {
    required: ['parentId', 'resolution'],
    optional: ['employeeId', 'evidenceFileId'],
  },
  OVERAGE_RETURN: {
    required: ['parentId', 'amountMinor', 'beneficiary', 'evidenceFileId'],
    optional: [],
  },
  DEBT_REPAYMENT: { required: ['courierId', 'amountMinor'], optional: ['evidenceFileId'] },
  SHORTAGE_PAYMENT: { required: ['discrepancyId', 'amountMinor'], optional: ['evidenceFileId'] },
  EXTRA_CASH: { required: ['courierId', 'amountMinor'], optional: ['evidenceFileId'] },
  EXTRA_CASH_RETURN: {
    required: ['parentId', 'amountMinor', 'beneficiary', 'evidenceFileId'],
    optional: [],
  },
  COMPANY_TRANSFER: {
    required: ['amountMinor', 'direction', 'moneyPlace', 'bankReference', 'evidenceFileId'],
    optional: [],
  },
  BANK_CHARGE: { required: ['amountMinor', 'bankReference', 'evidenceFileId'], optional: [] },
  REVERSAL: { required: ['parentId'], optional: ['evidenceFileId'] },
};

const MAX = 10n ** 15n;
/** Accounts whose balance no office cash posting may take below zero. */
const GUARDED_TYPES = new Set(['ASSET', 'LIABILITY']);

const notFound = () =>
  new DomainError('NOT_FOUND', 'OFFICE_CASH_NOT_FOUND', 'This office cash record does not exist.');
const rule = (code: string, message: string, field?: string, issue?: string) =>
  new DomainError(
    'RULE_VIOLATION',
    code,
    message,
    field ? [{ field, issue: issue ?? message }] : undefined,
  );
const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);
const invalid = (field: string, issue: string) =>
  new DomainError('INVALID_INPUT', 'OFFICE_CASH_INVALID', 'The record is not complete or valid.', [
    { field, issue },
  ]);

/** A record that is confirmed and not itself reversed. */
const LIVE_CONFIRMED = {
  status: 'CONFIRMED',
  children: { none: { type: 'REVERSAL', status: 'CONFIRMED' } },
} as const;

/**
 * Office and courier cash (T-SETTLEMENT-008; D-074e, D-074h, D-173a to D-173h). Every record is
 * made by one person and decided by another; the ledger posting is made once, in the same
 * transaction, through the development rules `office.*`. A bank deposit alone posts twice: when
 * the money leaves the office, and when the bank's evidence is confirmed. Records are never
 * edited or deleted: a mistake is corrected by a REVERSAL record that posts reversing entries.
 *
 * Lock order: the courier's cash, then that courier's books (as adjustments lock them), then the
 * market's office cash, then the record row, then ledger inserts.
 */
@Injectable()
export class OfficeCashService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly postings: PostingService,
    private readonly policies: PolicyResolver,
    private readonly files: FileQueries,
    private readonly accounts: AccountDirectory,
    private readonly couriers: CourierDirectory,
    private readonly names: PartyNames,
    private readonly payments: PaymentsService,
    private readonly repayments: DebtRepayments,
    private readonly audit: AuditLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    this.repayments.register({
      pending: (courierId, marketId, db) => this.pendingRepayments(db, courierId, marketId),
    });
  }

  // ── writing ───────────────────────────────────────────────────────────────

  /** The first person's record. Only a bank deposit moves money at this step. */
  async propose(
    tx: TransactionClient,
    input: OfficeCashInput,
    actor: OfficeCashActor,
  ): Promise<string> {
    assertOfficeCashAllowed(this.env);
    this.assertFields(input);
    const reason = cleanReason(input.reason);
    const market = await this.market(tx, input.marketId);
    for (const [field, value] of [
      ['amountMinor', input.amountMinor],
      ['countedMinor', input.countedMinor],
    ] as const) {
      const min = field === 'countedMinor' ? 0n : 1n;
      if (value !== undefined && (value < min || value > MAX)) {
        throw invalid(field, 'not a valid amount');
      }
    }
    const parent = input.parentId ? await this.parentOf(tx, input.parentId, input.marketId) : null;
    // Before the flow is looked up: a reversal has none of its own.
    if (parent?.type === 'REVERSAL') {
      throw rule('OFFICE_CASH_NOT_REVERSIBLE', 'Nothing can be recorded on a reversal.');
    }
    const policy = await this.assertFlow(tx, input.type, parent, input.marketId);
    const courierId = await this.courierOf(tx, input, parent);
    // A reversal carries no courier of its own, but waits its turn on the reversed record's.
    await this.lock(tx, input.marketId, courierId ?? parent?.courierId ?? null);
    if (input.evidenceFileId) await this.assertEvidence(input.evidenceFileId, actor.userId);

    const [id] = orderedUuids(1) as [string];
    const data: Parameters<TransactionClient['officeCashRecord']['create']>[0]['data'] = {
      id,
      marketId: input.marketId,
      currency: market.currency,
      type: input.type,
      amountMinor: input.amountMinor ?? 0n,
      parentId: input.parentId ?? null,
      discrepancyId: input.discrepancyId ?? null,
      courierId,
      beneficiary: input.beneficiary?.trim() || null,
      bankReference: input.bankReference?.trim() || null,
      reason,
      evidenceFileId: input.evidenceFileId ?? null,
      proposedBy: actor.userId,
    };

    switch (input.type) {
      case 'BANK_DEPOSIT':
        data.bankName = this.bankName(policy.bankName);
        data.departureTransactionId = await this.post(tx, {
          rule: 'office.deposit_sent',
          sourceId: id,
          marketId: input.marketId,
          currency: market.currency,
          input: { amountMinor: input.amountMinor },
        });
        break;
      case 'OFFICE_COUNT': {
        if (
          await tx.officeCashRecord.findFirst({
            where: { marketId: input.marketId, type: 'OFFICE_COUNT', status: 'PROPOSED' },
            select: { id: true },
          })
        ) {
          throw conflict('OFFICE_COUNT_OPEN', 'A count is already waiting for a second person.');
        }
        const book = await this.balance(tx, 'platform_cash', input.marketId, market.currency);
        data.countedMinor = input.countedMinor!;
        data.bookMinor = book;
        data.amountMinor =
          input.countedMinor! > book ? input.countedMinor! - book : book - input.countedMinor!;
        break;
      }
      case 'SHORTAGE_RESOLUTION':
        data.amountMinor = await this.openShortage(tx, parent!);
        data.resolution = input.resolution!;
        data.employeeId = await this.employee(input, actor);
        break;
      case 'OVERAGE_RETURN':
      case 'EXTRA_CASH_RETURN':
        await this.assertHeld(tx, input.type, parent!, input.amountMinor!);
        break;
      case 'DEBT_REPAYMENT':
        await this.assertOwed(tx, courierId!, input.marketId, market.currency, input.amountMinor!);
        break;
      case 'SHORTAGE_PAYMENT':
        await this.assertMissing(tx, input.discrepancyId!, input.marketId, input.amountMinor!);
        break;
      case 'EXTRA_CASH': {
        // Cash the books expect from this courier is a hand-in, not extra cash.
        const held = await this.payments.cashSummary(tx, courierId!, input.marketId);
        if (held.heldMinor > 0n) {
          throw rule(
            'OFFICE_CASH_HAND_IN_FIRST',
            'This courier still holds cash to hand in. Record the hand-in first; only what is above it is extra.',
          );
        }
        break;
      }
      case 'COMPANY_TRANSFER':
        data.direction = input.direction!;
        data.moneyPlace = input.moneyPlace!;
        if (input.direction === 'OUT') {
          await this.assertTransfer(tx, input.marketId, market.currency, {
            amountMinor: input.amountMinor!,
            moneyPlace: input.moneyPlace!,
          });
        }
        break;
      case 'BANK_CHARGE':
        data.bankName = this.bankName(policy.bankName);
        break;
      case 'REVERSAL':
        data.amountMinor = await this.reversibleAmount(tx, parent!, actor);
        break;
    }
    this.assertNotSubject(actor, data.courierId, data.employeeId);
    await tx.officeCashRecord.create({ data, select: { id: true } });
    await this.record(tx, actor, id, 'office_cash.proposed', {
      type: input.type,
      amountMinor: String(data.amountMinor),
    });
    return id;
  }

  /** The second person confirms; the posting is made once, here. */
  async confirm(
    tx: TransactionClient,
    input: OfficeCashConfirmation,
    actor: OfficeCashActor,
  ): Promise<void> {
    assertOfficeCashAllowed(this.env);
    const row = await this.locked(tx, input.id);
    this.assertDecidable(row, actor, input.expectedVersion);
    const type = row.type as OfficeCashType;
    const parent = row.parentId ? await this.parentOf(tx, row.parentId, row.marketId) : null;
    await this.assertFlow(tx, type, parent, row.marketId);
    if (
      type !== 'BANK_DEPOSIT' &&
      (input.bankReceivedMinor !== undefined ||
        input.returnedMinor !== undefined ||
        input.bankReference !== undefined)
    ) {
      throw invalid('bankReceivedMinor', 'only a bank deposit is confirmed with bank figures');
    }
    if (input.evidenceFileId) await this.assertEvidence(input.evidenceFileId, actor.userId);
    if (row.evidenceFileId) await this.assertEvidence(row.evidenceFileId, row.proposedBy);

    const posting = { sourceId: row.id, marketId: row.marketId, currency: row.currency };
    const amount = row.amountMinor;
    let posted: string | null = null;
    const extra: { bankReceivedMinor?: bigint; returnedMinor?: bigint; bankReference?: string } =
      {};

    switch (type) {
      case 'BANK_DEPOSIT': {
        const received = input.bankReceivedMinor;
        const returned = input.returnedMinor ?? 0n;
        const reference = input.bankReference?.trim();
        if (received === undefined || received < 0n || returned < 0n) {
          throw invalid('bankReceivedMinor', 'give what the bank counted and what it handed back');
        }
        if (!input.evidenceFileId) throw invalid('evidenceFileId', 'the bank evidence is required');
        if (!reference || reference.length < 3 || reference.length > 100) {
          throw invalid('bankReference', '3–100 characters from the bank evidence');
        }
        if (received + returned > amount) {
          throw rule(
            'DEPOSIT_COUNT_ABOVE_SENT',
            'The bank cannot count or hand back more than was sent.',
            'bankReceivedMinor',
          );
        }
        extra.bankReceivedMinor = received;
        extra.returnedMinor = returned;
        extra.bankReference = reference;
        posted = await this.post(tx, {
          ...posting,
          rule: 'office.deposit_confirmed',
          input: {
            bankReceivedMinor: received,
            returnedMinor: returned,
            shortMinor: amount - received - returned,
          },
        });
        break;
      }
      case 'OFFICE_COUNT': {
        const book = await this.balance(tx, 'platform_cash', row.marketId, row.currency);
        if (book !== row.bookMinor) {
          throw conflict(
            'OFFICE_COUNT_STALE',
            'Cash moved since this count. Reject it and count again.',
          );
        }
        if (amount > 0n) {
          posted = await this.post(tx, {
            ...posting,
            rule: row.countedMinor! < book ? 'office.count_short' : 'office.count_over',
            input: { amountMinor: amount },
          });
        }
        break;
      }
      case 'SHORTAGE_RESOLUTION':
        posted = await this.post(tx, {
          ...posting,
          rule:
            row.resolution === 'EMPLOYEE_DEBT'
              ? 'office.shortage_employee_debt'
              : 'office.shortage_loss',
          input:
            row.resolution === 'EMPLOYEE_DEBT'
              ? { employeeId: row.employeeId, amountMinor: amount }
              : { amountMinor: amount },
        });
        break;
      case 'OVERAGE_RETURN':
        posted = await this.post(tx, {
          ...posting,
          rule: 'office.overage_returned',
          input: { amountMinor: amount },
        });
        break;
      case 'DEBT_REPAYMENT':
        posted = await this.post(tx, {
          ...posting,
          rule: 'office.debt_repaid',
          input: { courierId: row.courierId, amountMinor: amount },
        });
        break;
      case 'SHORTAGE_PAYMENT': {
        const d = await tx.cashDiscrepancy.findUniqueOrThrow({
          where: { id: row.discrepancyId! },
        });
        if (d.status !== 'OPEN') {
          throw conflict(
            'DISCREPANCY_STATE_CONFLICT',
            'The review of this difference has started.',
          );
        }
        posted = await this.post(tx, {
          ...posting,
          rule: 'office.shortage_brought',
          input: {
            source: d.kind === 'COURIER_REMITTANCE_SHORTAGE' ? 'REMITTANCE' : 'COLLECTION',
            amountMinor: amount,
          },
        });
        break;
      }
      case 'EXTRA_CASH':
      case 'EXTRA_CASH_RETURN':
        posted = await this.post(tx, {
          ...posting,
          rule: type === 'EXTRA_CASH' ? 'office.extra_cash_received' : 'office.extra_cash_released',
          input: { courierId: row.courierId, amountMinor: amount },
        });
        break;
      case 'COMPANY_TRANSFER':
        if (row.direction === 'OUT') {
          await this.assertTransfer(tx, row.marketId, row.currency, {
            amountMinor: amount,
            moneyPlace: row.moneyPlace as 'OFFICE' | 'BANK',
          });
        }
        posted = await this.post(tx, {
          ...posting,
          rule:
            row.direction === 'OUT' ? 'office.company_transfer_out' : 'office.company_transfer_in',
          input: { place: row.moneyPlace, amountMinor: amount },
        });
        break;
      case 'BANK_CHARGE':
        posted = await this.post(tx, {
          ...posting,
          rule: 'office.bank_charge',
          input: { amountMinor: amount },
        });
        break;
      case 'REVERSAL':
        await this.reverse(tx, parent!, row.reason, actor);
        break;
    }

    await tx.officeCashRecord.update({
      where: { id: row.id },
      data: {
        status: 'CONFIRMED',
        decidedBy: actor.userId,
        decidedAt: new Date(),
        decisionEvidenceFileId: input.evidenceFileId ?? null,
        postingTransactionId: posted,
        ...extra,
        version: { increment: 1 },
      },
      select: { id: true },
    });
    await this.record(tx, actor, row.id, 'office_cash.confirmed', {
      type,
      amountMinor: amount.toString(),
    });
  }

  /** The second person refuses a record. Nothing is posted; a deposit can only be confirmed. */
  async reject(
    tx: TransactionClient,
    input: { id: string; expectedVersion: number; reason: string },
    actor: OfficeCashActor,
  ): Promise<void> {
    const reason = cleanReason(input.reason);
    const row = await this.locked(tx, input.id);
    this.assertDecidable(row, actor, input.expectedVersion);
    if (row.type === 'BANK_DEPOSIT') {
      throw rule(
        'DEPOSIT_NOT_REJECTABLE',
        'The money already left the office. Confirm what the bank counted or handed back.',
      );
    }
    await tx.officeCashRecord.update({
      where: { id: row.id },
      data: {
        status: 'REJECTED',
        decidedBy: actor.userId,
        decidedAt: new Date(),
        rejectReason: reason,
        version: { increment: 1 },
      },
      select: { id: true },
    });
    await this.record(tx, actor, row.id, 'office_cash.rejected', { type: row.type });
  }

  // ── reading ───────────────────────────────────────────────────────────────

  async get(id: string) {
    const row = await this.prisma.officeCashRecord.findUnique({ where: { id }, include: WITH });
    if (!row) throw notFound();
    return (await this.views([row]))[0]!;
  }

  async list(query: {
    marketId: string;
    type?: OfficeCashType;
    status?: OfficeCashStatus;
    cursor?: string;
    limit: number;
  }) {
    const rows = await this.prisma.officeCashRecord.findMany({
      where: {
        marketId: query.marketId,
        type: query.type,
        status: query.status,
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      include: WITH,
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await this.views(page),
      nextCursor: rows.length > query.limit ? page[page.length - 1]!.id : null,
    };
  }

  /** What the finance screen shows for one market: balances, the limit and what waits. */
  async overview(marketId: string) {
    const market = await this.market(this.prisma, marketId);
    const policy = await this.policies.get('accounting.office_cash', { marketId });
    // One snapshot, so the balances and the limit agree with each other.
    return this.prisma.$transaction(
      async (tx) => {
        const balance = (code: AccountCode) =>
          this.total(tx, code, marketId, market.currency).then(String);
        const figures = await this.limitFigures(tx, marketId, market.currency);
        const balances = {
          platformCash: await balance('platform_cash'),
          cashInTransit: await balance('cash_in_transit'),
          bankClearing: await balance('bank_clearing'),
          officeCashSuspense: await balance('office_cash_suspense'),
          overageHeld: await balance('office_overage_held'),
          extraCashHeld: await balance('courier_extra_cash_held'),
          employeeReceivable: await balance('employee_receivable'),
        };
        return {
          marketId,
          currency: market.currency,
          enabled: {
            bankDeposits: policy?.bankDeposits ?? false,
            officeCounts: policy?.officeCounts ?? false,
            debtRepayments: policy?.debtRepayments ?? false,
            shortagePayments: policy?.shortagePayments ?? false,
            extraCash: policy?.extraCash ?? false,
            companyTransfers: policy?.companyTransfers ?? false,
            bankCharges: policy?.bankCharges ?? false,
          },
          bankName: policy?.bankName ?? null,
          approvedForThisEnvironment:
            this.env.NODE_ENV !== 'production' || this.env.OFFICE_CASH_PRODUCTION_ENABLED,
          balances,
          transferLimit: {
            limitMinor: transferLimit(figures).toString(),
            moneyMinor: figures.moneyMinor.toString(),
            owedMinor: figures.owedMinor.toString(),
            resultMinor: figures.resultMinor.toString(),
            transferredOutMinor: figures.transferredOutMinor.toString(),
            notThereMinor: figures.notThereMinor.toString(),
          },
          shortages: await this.shortagesToReview(tx, marketId),
          held: await this.heldMoney(tx, marketId),
          courierShortages: await this.courierShortages(tx, marketId),
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30_000 },
    );
  }

  /** A short-lived link to one of a record's two evidence files; the read is audited. */
  async evidence(id: string, which: 'PROPOSAL' | 'DECISION', actor: OfficeCashActor) {
    const row = await this.prisma.officeCashRecord.findUnique({ where: { id } });
    if (!row) throw notFound();
    const fileId = which === 'PROPOSAL' ? row.evidenceFileId : row.decisionEvidenceFileId;
    if (!fileId) throw new DomainError('NOT_FOUND', 'FILE_NOT_FOUND', 'File not found.');
    const download = await this.files.privateDownload('OFFICE_CASH_EVIDENCE', fileId);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'office_cash.evidence_viewed',
      resourceType: 'office_cash_record',
      resourceId: id,
      requestId: actor.requestId,
    });
    return download;
  }

  // ── what waits ────────────────────────────────────────────────────────────

  /** Short counts and short deposits that no live review covers yet. */
  private async shortagesToReview(tx: TransactionClient, marketId: string) {
    const rows = await tx.officeCashRecord.findMany({
      where: {
        marketId,
        ...LIVE_CONFIRMED,
        type: { in: ['OFFICE_COUNT', 'BANK_DEPOSIT'] },
        amountMinor: { gt: 0n },
      },
      include: { children: { include: { children: true } } },
      orderBy: { id: 'asc' },
    });
    return rows.flatMap((r) => {
      // A review that waits or stands takes the shortage off the list.
      const reviewed = r.children.some((c) => c.type === 'SHORTAGE_RESOLUTION' && isLive(c));
      const short = reviewed ? 0n : shortageOf(r);
      return short > 0n
        ? [
            {
              recordId: r.id,
              type: r.type,
              amountMinor: short.toString(),
              createdAt: r.createdAt.toISOString(),
            },
          ]
        : [];
    });
  }

  /** Money held for an owner that has not been paid out yet. */
  private async heldMoney(tx: TransactionClient, marketId: string) {
    const rows = await tx.officeCashRecord.findMany({
      where: { marketId, ...LIVE_CONFIRMED, type: { in: ['OFFICE_COUNT', 'EXTRA_CASH'] } },
      include: { children: { include: { children: true } } },
      orderBy: { id: 'asc' },
    });
    const names = await this.names.lookup(
      rows.map((r) => ({ partyType: 'COURIER', partyId: r.courierId })),
    );
    return rows.flatMap((r) => {
      if (r.type === 'OFFICE_COUNT' && !(r.countedMinor! > r.bookMinor!)) return [];
      const used = r.children
        .filter((c) => c.type !== 'REVERSAL' && isLive(c))
        .reduce((sum, c) => sum + c.amountMinor, 0n);
      const left = r.amountMinor - used;
      return left > 0n
        ? [
            {
              recordId: r.id,
              type: r.type,
              courierId: r.courierId,
              courierName: r.courierId ? (names.get(`COURIER:${r.courierId}`) ?? null) : null,
              remainingMinor: left.toString(),
              createdAt: r.createdAt.toISOString(),
            },
          ]
        : [];
    });
  }

  /** Open platform cash shortages of couriers, with what is still missing. */
  private async courierShortages(tx: TransactionClient, marketId: string) {
    const rows = await tx.cashDiscrepancy.findMany({
      where: {
        marketId,
        status: 'OPEN',
        custody: 'PLATFORM',
        kind: { not: 'OVERPAYMENT_KEPT' },
        differenceMinor: { lt: 0n },
      },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    const brought = await broughtCash(
      tx,
      rows.map((r) => r.id),
    );
    const names = await this.names.lookup(
      rows.map((r) => ({ partyType: 'COURIER', partyId: r.courierId })),
    );
    return rows.flatMap((d) => {
      const left = -d.differenceMinor - (brought.get(d.id) ?? 0n);
      return left > 0n
        ? [
            {
              discrepancyId: d.id,
              courierId: d.courierId,
              courierName: names.get(`COURIER:${d.courierId}`) ?? null,
              remainingMinor: left.toString(),
              createdAt: d.createdAt.toISOString(),
            },
          ]
        : [];
    });
  }

  // ── the company transfer limit ────────────────────────────────────────────

  private async limitFigures(
    tx: TransactionClient,
    marketId: string,
    currency: string,
  ): Promise<TransferLimitFigures> {
    const rows = await tx.$queryRaw<{ code: string; net_debit: string }[]>`
      SELECT a.code,
             COALESCE(SUM(CASE WHEN e.direction = 'DEBIT' THEN e.amount_minor
                               ELSE -e.amount_minor END), 0)::text AS net_debit
        FROM ledger_accounts a
        JOIN ledger_entries e ON e.account_id = a.id
       WHERE a.market_id = ${marketId}::uuid AND a.currency = ${currency}
       GROUP BY a.id`;
    let money = 0n;
    let owed = 0n;
    let result = 0n;
    let notThere = 0n;
    for (const r of rows) {
      const net = BigInt(r.net_debit);
      const type = catalogueAccount(r.code)?.type;
      if (r.code === 'platform_cash' || r.code === 'bank_clearing') money += net;
      else if (type === 'LIABILITY') owed += net < 0n ? -net : 0n;
      else if (type === 'REVENUE' || type === 'EXPENSE') result -= net;
      else if (NOT_THERE.has(r.code)) notThere += net > 0n ? net : 0n;
      // An account the chart does not know is treated as owed, never as money.
      else if (type === undefined) owed += net < 0n ? -net : net;
    }
    const out = await tx.officeCashRecord.aggregate({
      where: { marketId, currency, type: 'COMPANY_TRANSFER', direction: 'OUT', ...LIVE_CONFIRMED },
      _sum: { amountMinor: true },
    });
    return {
      moneyMinor: money,
      owedMinor: owed,
      resultMinor: result,
      transferredOutMinor: out._sum.amountMinor ?? 0n,
      notThereMinor: notThere,
    };
  }

  private async assertTransfer(
    tx: TransactionClient,
    marketId: string,
    currency: string,
    t: { amountMinor: bigint; moneyPlace: 'OFFICE' | 'BANK' },
  ): Promise<void> {
    const limit = transferLimit(await this.limitFigures(tx, marketId, currency));
    if (t.amountMinor > limit) {
      throw rule(
        'COMPANY_TRANSFER_ABOVE_LIMIT',
        "Only the platform's own earned money that is not owed to anyone can move to the company books.",
        'amountMinor',
        `limit ${limit}`,
      );
    }
    const place = t.moneyPlace === 'OFFICE' ? 'platform_cash' : 'bank_clearing';
    const there = await this.balance(tx, place, marketId, currency);
    if (t.amountMinor > there) throw insufficient(place, there);
  }

  // ── checks ────────────────────────────────────────────────────────────────

  private assertFields(input: OfficeCashInput): void {
    const { required, optional } = FIELDS[input.type];
    const allowed = new Set<string>([...required, ...optional, 'type', 'marketId', 'reason']);
    const extra = Object.entries(input).find(([k, v]) => v !== undefined && !allowed.has(k));
    if (extra) throw invalid(extra[0], 'does not belong to this type of record');
    const missing = required.find((f) => input[f] === undefined || input[f] === '');
    if (missing) throw invalid(missing, 'required for this type of record');
    for (const [field, max] of [
      ['beneficiary', 200],
      ['bankReference', 100],
    ] as const) {
      const value = input[field]?.trim();
      if (value !== undefined && (value.length < 3 || value.length > max)) {
        throw invalid(field, `3–${max} characters`);
      }
    }
  }

  private async market(db: TransactionClient, marketId: string) {
    const market = await db.market.findUnique({
      where: { id: marketId },
      select: { currencyCode: true },
    });
    if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    return { currency: market.currencyCode };
  }

  private async assertFlow(
    tx: TransactionClient,
    type: OfficeCashType,
    parent: Row | null,
    marketId: string,
  ) {
    // The reversal of a review follows the flow of the count or deposit that was reviewed.
    const of =
      parent?.type === 'SHORTAGE_RESOLUTION'
        ? await this.parentOf(tx, parent.parentId!, marketId)
        : parent;
    const flow = flowOf(type, of?.type as OfficeCashType | undefined);
    const policy = await this.policies.get('accounting.office_cash', { marketId }, tx);
    if (!policy?.[flow]) {
      throw rule('OFFICE_CASH_DISABLED', 'This kind of record is not enabled for this market.');
    }
    return policy;
  }

  private bankName(name: string | undefined): string {
    if (!name) {
      throw rule('OFFICE_CASH_BANK_NOT_SET', 'Set the bank for this market in the policy first.');
    }
    return name;
  }

  private async parentOf(tx: TransactionClient, parentId: string, marketId: string) {
    const parent = await tx.officeCashRecord.findUnique({ where: { id: parentId } });
    if (!parent || parent.marketId !== marketId) throw notFound();
    return parent;
  }

  /** The courier a record is about, checked to exist in the market. */
  private async courierOf(
    tx: TransactionClient,
    input: OfficeCashInput,
    parent: Row | null,
  ): Promise<string | null> {
    if (input.type === 'EXTRA_CASH_RETURN') return parent!.courierId;
    if (input.type === 'SHORTAGE_PAYMENT') {
      const d = await tx.cashDiscrepancy.findUnique({
        where: { id: input.discrepancyId! },
        select: { courierId: true, marketId: true },
      });
      if (!d || d.marketId !== input.marketId) {
        throw new DomainError(
          'NOT_FOUND',
          'DISCREPANCY_NOT_FOUND',
          'This cash difference does not exist.',
        );
      }
      return d.courierId;
    }
    if (input.type === 'EXTRA_CASH') {
      if ((await this.couriers.get().marketOf(input.courierId!, tx)) !== input.marketId) {
        throw new DomainError(
          'NOT_FOUND',
          'COURIER_NOT_FOUND',
          'There is no such courier in this market.',
        );
      }
      return input.courierId!;
    }
    // A debt stays payable even where the courier no longer works: the books decide.
    return input.courierId ?? null;
  }

  private async lock(tx: TransactionClient, marketId: string, courierId: string | null) {
    if (courierId) {
      await lockCourierCash(tx, courierId);
      await lockPartyBooks(tx, 'COURIER', courierId, marketId);
    }
    await lockOfficeCash(tx, marketId);
  }

  private async locked(tx: TransactionClient, id: string): Promise<Row> {
    const peek = await tx.officeCashRecord.findUnique({
      where: { id },
      select: { marketId: true, courierId: true, parentId: true, type: true },
    });
    if (!peek) throw notFound();
    let courierId = peek.courierId;
    if (!courierId && peek.type === 'REVERSAL' && peek.parentId) {
      courierId = (
        await tx.officeCashRecord.findUniqueOrThrow({
          where: { id: peek.parentId },
          select: { courierId: true },
        })
      ).courierId;
    }
    await this.lock(tx, peek.marketId, courierId);
    await tx.$queryRaw`SELECT id::text FROM office_cash_records WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.officeCashRecord.findUniqueOrThrow({ where: { id } });
  }

  private assertDecidable(row: Row, actor: OfficeCashActor, expectedVersion: number): void {
    if (row.status !== 'PROPOSED') {
      throw conflict('OFFICE_CASH_STATE', 'This record was already decided.');
    }
    if (row.proposedBy === actor.userId) {
      throw new DomainError(
        'FORBIDDEN',
        'FOUR_EYES_REQUIRED',
        'A different person must decide this record.',
      );
    }
    this.assertNotSubject(actor, row.courierId, row.employeeId);
    if (row.version !== expectedVersion) {
      throw conflict('OFFICE_CASH_VERSION_CONFLICT', 'The record changed since it was read.');
    }
  }

  private assertNotSubject(
    actor: OfficeCashActor,
    courierId: string | null | undefined,
    employeeId: string | null | undefined,
  ): void {
    if (actor.userId === courierId || actor.userId === employeeId) {
      throw new DomainError(
        'FORBIDDEN',
        'OFFICE_CASH_OWN_RECORD',
        'Nobody records or decides cash that is about themselves.',
      );
    }
  }

  private async assertEvidence(fileId: string, uploaderId: string): Promise<void> {
    if (!(await this.files.isAttachable('OFFICE_CASH_EVIDENCE', fileId, uploaderId))) {
      throw new DomainError(
        'RULE_VIOLATION',
        'EVIDENCE_NOT_ATTACHABLE',
        'Attach a finished evidence file that you uploaded.',
        [{ field: 'evidenceFileId', issue: 'a READY OFFICE_CASH_EVIDENCE upload of yours' }],
      );
    }
  }

  private async employee(input: OfficeCashInput, actor: OfficeCashActor): Promise<string | null> {
    if (input.resolution !== 'EMPLOYEE_DEBT') {
      if (input.employeeId) throw invalid('employeeId', 'only a debt names an employee');
      return null;
    }
    if (!input.employeeId) throw invalid('employeeId', 'name who owes the shortage');
    if (!input.evidenceFileId) throw invalid('evidenceFileId', 'a debt needs proof of fault');
    const staff = await this.accounts.matching([input.employeeId], { role: 'STAFF' });
    if (!staff.has(input.employeeId)) {
      throw rule(
        'OFFICE_CASH_NOT_STAFF',
        'Only a platform staff member can owe an office shortage.',
      );
    }
    this.assertNotSubject(actor, null, input.employeeId);
    return input.employeeId;
  }

  /** The shortage of a confirmed count or deposit that still waits in suspense. */
  private async openShortage(tx: TransactionClient, parent: Row): Promise<bigint> {
    await this.assertLive(tx, parent);
    const short = shortageOf(parent);
    if (short <= 0n) throw rule('OFFICE_CASH_NO_SHORTAGE', 'This record has no shortage.');
    const live = await tx.officeCashRecord.count({
      where: { parentId: parent.id, type: 'SHORTAGE_RESOLUTION', ...NOT_UNDONE },
    });
    if (live > 0)
      throw conflict('OFFICE_CASH_REVIEW_EXISTS', 'This shortage was already reviewed.');
    return short;
  }

  private async assertLive(tx: TransactionClient, record: Row): Promise<void> {
    const reversal = await tx.officeCashRecord.count({
      where: { parentId: record.id, type: 'REVERSAL', status: { not: 'REJECTED' } },
    });
    if (record.status !== 'CONFIRMED' || reversal > 0) {
      throw conflict('OFFICE_CASH_PARENT_STATE', 'That record is not confirmed, or is reversed.');
    }
  }

  private async assertHeld(
    tx: TransactionClient,
    type: 'OVERAGE_RETURN' | 'EXTRA_CASH_RETURN',
    parent: Row,
    amountMinor: bigint,
  ): Promise<void> {
    await this.assertLive(tx, parent);
    const holds =
      type === 'OVERAGE_RETURN'
        ? parent.type === 'OFFICE_COUNT' && parent.countedMinor! > parent.bookMinor!
        : parent.type === 'EXTRA_CASH';
    if (!holds) throw rule('OFFICE_CASH_NOTHING_HELD', 'That record holds no money of this kind.');
    const used = await tx.officeCashRecord.aggregate({
      where: { parentId: parent.id, type, ...NOT_UNDONE },
      _sum: { amountMinor: true },
    });
    const left = parent.amountMinor - (used._sum.amountMinor ?? 0n);
    if (amountMinor > left) {
      throw rule(
        'OFFICE_CASH_ABOVE_HELD',
        'This is more than the money held.',
        'amountMinor',
        `held ${left}`,
      );
    }
  }

  private async pendingRepayments(
    db: TransactionClient,
    courierId: string,
    marketId: string,
  ): Promise<bigint> {
    const sum = await db.officeCashRecord.aggregate({
      where: { courierId, marketId, type: 'DEBT_REPAYMENT', status: 'PROPOSED' },
      _sum: { amountMinor: true },
    });
    return sum._sum.amountMinor ?? 0n;
  }

  /**
   * D-173d: at most the reviewed debt, less what is being repaid and less what an open adjustment
   * would deduct from earnings, so the same debt is never collected twice.
   */
  private async assertOwed(
    tx: TransactionClient,
    courierId: string,
    marketId: string,
    currency: string,
    amountMinor: bigint,
  ): Promise<void> {
    const owed = await this.balance(tx, 'courier_receivable', marketId, currency, courierId);
    const deducting = await tx.ledgerAdjustment.aggregate({
      where: {
        template: 'COURIER_RECEIVABLE_RECOVERY',
        partyId: courierId,
        marketId,
        status: 'PROPOSED',
        expiresAt: { gt: new Date() },
      },
      _sum: { amountMinor: true },
    });
    const left =
      owed -
      (deducting._sum.amountMinor ?? 0n) -
      (await this.pendingRepayments(tx, courierId, marketId));
    if (amountMinor > left) {
      throw rule(
        'OFFICE_CASH_ABOVE_DEBT',
        'This is more than the courier still owes after review.',
        'amountMinor',
        `owed ${left > 0n ? left : 0n}`,
      );
    }
  }

  /** D-173e: at most what is still missing, while the review has not started. */
  private async assertMissing(
    tx: TransactionClient,
    discrepancyId: string,
    marketId: string,
    amountMinor: bigint,
  ): Promise<void> {
    const d = await tx.cashDiscrepancy.findUniqueOrThrow({ where: { id: discrepancyId } });
    if (d.custody !== 'PLATFORM') {
      throw rule('CASH_HELD_BY_MERCHANT', 'The merchant holds this cash, not the platform.');
    }
    if (d.status !== 'OPEN') {
      throw conflict(
        'DISCREPANCY_STATE_CONFLICT',
        'The review of this difference has started; reject the proposal first.',
      );
    }
    const short = resolvableShortage(d);
    const posted =
      d.kind === 'COURIER_REMITTANCE_SHORTAGE'
        ? await this.ledger.hasPosting(REVIEW_KINDS.shortage, 'cash_discrepancy', d.id, tx)
        : await this.ledger.hasPosting(CASH_KINDS.delivered, 'payment', d.paymentId ?? '', tx);
    if (d.marketId !== marketId || !posted) {
      throw rule(
        'DISCREPANCY_NOT_IN_BOOKS',
        'This difference was recorded before the books existed; it cannot be settled through them.',
      );
    }
    const used = await tx.officeCashRecord.aggregate({
      where: { discrepancyId, ...NOT_UNDONE },
      _sum: { amountMinor: true },
    });
    const left = short - (used._sum.amountMinor ?? 0n);
    if (amountMinor > left) {
      throw rule(
        'OFFICE_CASH_ABOVE_MISSING',
        'This is more than the cash still missing.',
        'amountMinor',
        `missing ${left}`,
      );
    }
  }

  // ── reversal ──────────────────────────────────────────────────────────────

  /** A confirmed record can be reversed while nothing else was built on it. */
  private async reversibleAmount(
    tx: TransactionClient,
    parent: Row,
    actor: OfficeCashActor,
  ): Promise<bigint> {
    await this.assertLive(tx, parent);
    this.assertNotSubject(actor, parent.courierId, parent.employeeId);
    if (parent.amountMinor === 0n) {
      throw rule('OFFICE_CASH_NOT_REVERSIBLE', 'Nothing was posted for this record.');
    }
    await this.assertNothingBuiltOn(tx, parent);
    return parent.amountMinor;
  }

  private async assertNothingBuiltOn(tx: TransactionClient, parent: Row): Promise<void> {
    const dependents = await tx.officeCashRecord.count({
      where: { parentId: parent.id, type: { not: 'REVERSAL' }, ...NOT_UNDONE },
    });
    if (dependents > 0) {
      throw conflict(
        'OFFICE_CASH_HAS_DEPENDENTS',
        'Reverse or reject what was recorded on this one first.',
      );
    }
    if (parent.discrepancyId) {
      const d = await tx.cashDiscrepancy.findUniqueOrThrow({
        where: { id: parent.discrepancyId },
        select: { status: true },
      });
      if (d.status !== 'OPEN') {
        throw conflict(
          'DISCREPANCY_STATE_CONFLICT',
          'The review of this difference has started; this cash can no longer be taken back.',
        );
      }
    }
  }

  private async reverse(
    tx: TransactionClient,
    parent: Row,
    reason: string,
    actor: OfficeCashActor,
  ): Promise<void> {
    this.assertNotSubject(actor, parent.courierId, parent.employeeId);
    await this.assertNothingBuiltOn(tx, parent);
    const originals = [parent.postingTransactionId, parent.departureTransactionId].filter(
      (id): id is string => id !== null,
    );
    const touched: string[] = [];
    for (const transactionId of originals) {
      const done = await this.ledger.reverse(tx, { transactionId, reason });
      if (done.replayed) {
        throw conflict('OFFICE_CASH_ALREADY_REVERSED', 'This record was already reversed.');
      }
      touched.push(done.transactionId);
    }
    await this.assertNothingNegative(tx, touched);
  }

  // ── posting and balances ──────────────────────────────────────────────────

  /** Posts through the rule, then refuses the whole step if money went below zero. */
  private async post(
    tx: TransactionClient,
    p: {
      rule: string;
      sourceId: string;
      marketId: string;
      currency: string;
      input: unknown;
    },
  ): Promise<string> {
    const posted = await this.postings.record(tx, {
      ...p,
      description: `Office cash: ${p.rule}`,
      metadata: { officeCashRecordId: p.sourceId },
    });
    if (!posted || posted.replayed) {
      throw conflict('OFFICE_CASH_ALREADY_POSTED', 'This record was already posted.');
    }
    await this.assertNothingNegative(tx, [posted.transactionId]);
    return posted.transactionId;
  }

  /**
   * Every account a posting took money from (an asset credited, a liability debited) must still be
   * zero or more. Under the market's office cash lock, so two requests cannot both pass.
   */
  private async assertNothingNegative(
    tx: TransactionClient,
    transactionIds: readonly string[],
  ): Promise<void> {
    if (transactionIds.length === 0) return;
    const entries = await tx.ledgerEntry.findMany({
      where: { transactionId: { in: [...transactionIds] } },
      select: {
        direction: true,
        accountId: true,
        account: { select: { code: true, normalSide: true } },
      },
    });
    for (const e of entries) {
      const type = catalogueAccount(e.account.code)?.type;
      if (!type || !GUARDED_TYPES.has(type) || e.direction === e.account.normalSide) continue;
      const { balanceMinor } = await this.ledger.balance(e.accountId, tx);
      if (balanceMinor < 0n) throw insufficient(e.account.code, balanceMinor);
    }
  }

  private balance(
    tx: TransactionClient,
    code: AccountCode,
    marketId: string,
    currency: string,
    ownerId: string | null = null,
  ): Promise<bigint> {
    const ownerType = catalogueAccount(code)!.owner;
    return this.ledger.balanceOf({ code, ownerType, ownerId, marketId, currency }, tx);
  }

  /** The balance of a code over every owner, on its normal side. */
  private async total(
    tx: TransactionClient,
    code: AccountCode,
    marketId: string,
    currency: string,
  ): Promise<bigint> {
    const [row] = await tx.$queryRaw<{ net_debit: string }[]>`
      SELECT COALESCE(SUM(CASE WHEN e.direction = 'DEBIT' THEN e.amount_minor
                               ELSE -e.amount_minor END), 0)::text AS net_debit
        FROM ledger_accounts a
        JOIN ledger_entries e ON e.account_id = a.id
       WHERE a.code = ${code} AND a.market_id = ${marketId}::uuid AND a.currency = ${currency}`;
    const net = BigInt(row?.net_debit ?? '0');
    return catalogueAccount(code)!.normalSide === 'DEBIT' ? net : -net;
  }

  // ── views and plumbing ────────────────────────────────────────────────────

  private async views(rows: RowWith[]) {
    const names = await this.names.lookup(
      rows.flatMap((r) => [
        { partyType: 'COURIER', partyId: r.courierId },
        { partyType: 'EMPLOYEE', partyId: r.employeeId },
      ]),
    );
    return rows.map((r) => ({
      id: r.id,
      marketId: r.marketId,
      currency: r.currency,
      type: r.type as OfficeCashType,
      status: r.status as OfficeCashStatus,
      amountMinor: r.amountMinor.toString(),
      parentId: r.parentId,
      parentType: (r.parent?.type ?? null) as OfficeCashType | null,
      discrepancyId: r.discrepancyId,
      courierId: r.courierId,
      courierName: r.courierId ? (names.get(`COURIER:${r.courierId}`) ?? null) : null,
      employeeId: r.employeeId,
      employeeName: r.employeeId ? (names.get(`EMPLOYEE:${r.employeeId}`) ?? null) : null,
      countedMinor: r.countedMinor?.toString() ?? null,
      bookMinor: r.bookMinor?.toString() ?? null,
      resolution: r.resolution,
      direction: r.direction,
      moneyPlace: r.moneyPlace,
      bankName: r.bankName,
      bankReference: r.bankReference,
      bankReceivedMinor: r.bankReceivedMinor?.toString() ?? null,
      returnedMinor: r.returnedMinor?.toString() ?? null,
      beneficiary: r.beneficiary,
      reason: r.reason,
      hasEvidence: r.evidenceFileId !== null,
      hasDecisionEvidence: r.decisionEvidenceFileId !== null,
      reversed: r.children.some((c) => c.type === 'REVERSAL' && c.status === 'CONFIRMED'),
      proposedBy: r.proposedBy,
      decidedBy: r.decidedBy,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      rejectReason: r.rejectReason,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** Audit rows carry ids, the type and the amount only: never the reason or a file. */
  private record(
    tx: TransactionClient,
    actor: OfficeCashActor,
    id: string,
    action: string,
    metadata: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'office_cash_record',
        resourceId: id,
        requestId: actor.requestId,
        metadata,
      },
      tx,
    );
  }
}

/** A record that still counts: waiting or confirmed, and not reversed. */
const NOT_UNDONE = {
  status: { not: 'REJECTED' },
  children: { none: { type: 'REVERSAL', status: 'CONFIRMED' } },
} as const;

function isLive(r: { status: string; children: { type: string; status: string }[] }): boolean {
  return (
    r.status !== 'REJECTED' &&
    !r.children.some((v) => v.type === 'REVERSAL' && v.status === 'CONFIRMED')
  );
}

const WITH = {
  parent: { select: { type: true } },
  children: { select: { type: true, status: true } },
} as const;
type RowWith = Row & {
  parent: { type: string } | null;
  children: { type: string; status: string }[];
};

/** Receivables and suspense: recorded as owed to the platform, but not there. */
const NOT_THERE = new Set([
  'merchant_receivable',
  'courier_receivable',
  'employee_receivable',
  'cash_collection_suspense',
  'cash_remittance_suspense',
  'office_cash_suspense',
]);

/** What a confirmed count or deposit left in suspense. */
function shortageOf(r: Row): bigint {
  if (r.type === 'OFFICE_COUNT') {
    return r.countedMinor! < r.bookMinor! ? r.amountMinor : 0n;
  }
  if (r.type === 'BANK_DEPOSIT' && r.bankReceivedMinor !== null) {
    return r.amountMinor - r.bankReceivedMinor - r.returnedMinor!;
  }
  return 0n;
}

function insufficient(account: string, balance: bigint) {
  return account === 'platform_cash'
    ? rule(
        'OFFICE_CASH_INSUFFICIENT',
        'The office does not hold that much cash.',
        'amountMinor',
        `${balance}`,
      )
    : rule(
        'OFFICE_CASH_BALANCE_TOO_LOW',
        'The books do not hold that much in this account.',
        'amountMinor',
        account,
      );
}
