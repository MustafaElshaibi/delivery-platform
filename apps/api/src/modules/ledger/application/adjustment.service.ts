import { Injectable } from '@nestjs/common';
import type { LedgerAdjustment as Row } from '../../../generated/prisma/client.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { orderedUuids } from '../../../common/ids/ordered-uuid.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { FileQueries } from '../../files/files.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { PartyNames } from './party-names.js';
import {
  type AdjustmentKind,
  type AdjustmentStatus,
  type AdjustmentTerms,
  approvalHash,
  isReversibleByAdjustment,
  isSettlementOwned,
  isTemplate,
  type PartyType,
  REVERSAL_ADJUSTMENT,
  TEMPLATE_SPECS,
} from '../domain/adjustment.js';
import { MAX_AMOUNT_MINOR } from '../domain/posting-rules.js';
import { currentVersion } from '../domain/posting-rules/registry.js';
import { LedgerSettlementReader } from './ledger-settlement-reader.js';
import { lockPartyBooks } from './cash-drawer.js';
import { DebtRepayments } from './debt-repayments.js';
import { LedgerService } from './ledger.service.js';
import { CourierDirectory } from './party-directory.js';
import { PostingService } from './posting.service.js';

export const ADJUSTMENT_EVENTS = { APPROVED: 'ledger.adjustment_approved' } as const;

export interface AdjustmentActor {
  userId: string;
  requestId?: string;
}

export interface ProposeAdjustmentInput {
  /** A template name, or `REVERSAL`. */
  kind: AdjustmentKind;
  /** Templates only. */
  marketId?: string;
  partyId?: string;
  amountMinor?: bigint;
  /** `REVERSAL` only. */
  reversesTransactionId?: string;
  reason: string;
  /** A finished private evidence upload of the proposer. */
  evidenceFileId?: string;
}

export interface AdjustmentStep {
  adjustmentId: string;
  expectedVersion: number;
}

export interface AdjustmentView {
  id: string;
  marketId: string;
  currency: string;
  kind: AdjustmentKind;
  ruleVersion: number | null;
  partyType: PartyType | null;
  partyId: string | null;
  /** Display name of the party (staff screens), null when unknown. */
  partyName: string | null;
  amountMinor: string;
  reversesTransactionId: string | null;
  reason: string;
  evidenceFileId: string | null;
  status: AdjustmentStatus;
  proposedBy: string;
  approvedBy: string | null;
  rejectedBy: string | null;
  rejectReason: string | null;
  decidedAt: string | null;
  approvalHash: string;
  expiresAt: string;
  ledgerTransactionId: string | null;
  version: number;
  createdAt: string;
}

export interface AdjustmentQuery {
  status?: AdjustmentStatus;
  marketId?: string;
  partyId?: string;
  limit: number;
  cursor?: string;
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'ADJUSTMENT_NOT_FOUND', 'Ledger adjustment not found.');
const rule = (code: string, message: string) => new DomainError('RULE_VIOLATION', code, message);
const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);
const fourEyes = (message: string) => new DomainError('FORBIDDEN', 'FOUR_EYES_REQUIRED', message);

function reasonOf(value: string, field = 'reason'): string {
  const text = value.trim();
  if (text.length < 3 || text.length > 500) {
    throw new DomainError('INVALID_INPUT', 'ADJUSTMENT_REASON_REQUIRED', 'A reason is required.', [
      { field, issue: '3–500 characters' },
    ]);
  }
  return text;
}

/**
 * Authorised ledger adjustments (T-SETTLEMENT-002 R8, settlement-lifecycle §3.1 and §6.1): a
 * template posting or a manual reversal, proposed by one person and approved by another. The
 * approval posts exactly once, in its own transaction, through `PostingService` or
 * `LedgerService.reverse`. Nothing here writes settlement tables: the party's next statement picks
 * the new entries up as ordinary unclaimed ledger entries.
 *
 * Lock order: the party (or the reversed transaction) advisory lock, then the adjustment row,
 * then ledger inserts last (§7.1). The statement builder never takes the adjustment lock.
 */
@Injectable()
export class AdjustmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly posting: PostingService,
    private readonly policies: PolicyResolver,
    private readonly files: FileQueries,
    private readonly merchants: MerchantQueries,
    private readonly partyNames: PartyNames,
    private readonly couriers: CourierDirectory,
    private readonly settlementReader: LedgerSettlementReader,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
    private readonly repayments: DebtRepayments,
  ) {}

  /** A proposal. Nothing is posted until a different person approves it. */
  async propose(
    tx: TransactionClient,
    input: ProposeAdjustmentInput,
    actor: AdjustmentActor,
  ): Promise<string> {
    const reason = reasonOf(input.reason);
    const [id] = orderedUuids(1) as [string];
    const policy = await this.policies.require('ledger.adjustments', {}, tx);
    this.assertFits(input);
    if (input.evidenceFileId) {
      await this.assertEvidence(input.evidenceFileId, actor.userId);
    }

    this.assertListed(policy.enabledTemplates, input.kind);
    const terms =
      input.kind === REVERSAL_ADJUSTMENT
        ? await this.reversalTerms(tx, id, input, reason)
        : await this.templateTerms(tx, id, input, reason, 'PROPOSE');

    await tx.ledgerAdjustment.create({
      data: {
        id,
        marketId: terms.marketId,
        currency: terms.currency,
        template: terms.kind === REVERSAL_ADJUSTMENT ? null : terms.kind,
        ruleVersion: terms.ruleVersion,
        partyType: terms.partyType,
        partyId: terms.partyId,
        amountMinor: terms.amountMinor,
        reversesTransactionId: terms.reversesTransactionId,
        reason,
        evidenceFileId: terms.evidenceFileId,
        proposedBy: actor.userId,
        approvalHash: approvalHash(terms),
        expiresAt: new Date(Date.now() + policy.proposalExpiryHours * 3_600_000),
      },
      select: { id: true },
    });
    await this.record(tx, actor, id, 'ledger.adjustment_proposed', {
      kind: terms.kind,
      amountMinor: terms.amountMinor.toString(),
    });
    return id;
  }

  /** PROPOSED → APPROVED by a different person, with the terms re-checked; posts once. */
  async approve(
    tx: TransactionClient,
    input: AdjustmentStep & { expectedHash: string },
    actor: AdjustmentActor,
  ): Promise<void> {
    const row = await this.locked(tx, input.adjustmentId);
    if (row.status !== 'PROPOSED') {
      throw conflict('ADJUSTMENT_STATE', 'This adjustment was already decided.');
    }
    if (row.proposedBy === actor.userId) {
      throw fourEyes('A different person must approve this adjustment.');
    }
    this.assertVersion(row, input);
    const terms = this.termsOf(row);
    if (row.approvalHash !== input.expectedHash || approvalHash(terms) !== row.approvalHash) {
      throw conflict('ADJUSTMENT_HASH_MISMATCH', 'The adjustment terms differ from what was read.');
    }
    if (row.expiresAt <= new Date()) {
      throw conflict('ADJUSTMENT_EXPIRED', 'This proposal has expired.');
    }
    const policy = await this.policies.require('ledger.adjustments', {}, tx);
    this.assertListed(policy.enabledTemplates, terms.kind);
    if (row.evidenceFileId) await this.assertEvidence(row.evidenceFileId, row.proposedBy);

    let ledgerTransactionId: string;
    if (terms.kind === REVERSAL_ADJUSTMENT) {
      ledgerTransactionId = await this.postReversal(tx, row, terms);
    } else {
      ledgerTransactionId = await this.postTemplate(tx, row, terms);
    }
    await tx.ledgerAdjustment.updateMany({
      where: { id: row.id },
      data: {
        status: 'APPROVED',
        approvedBy: actor.userId,
        decidedAt: new Date(),
        ledgerTransactionId,
        version: { increment: 1 },
      },
    });
    await this.outbox.append(tx, {
      eventType: ADJUSTMENT_EVENTS.APPROVED,
      aggregateType: 'ledger_adjustment',
      aggregateId: row.id,
      payload: { adjustmentId: row.id },
    });
    await this.record(tx, actor, row.id, 'ledger.adjustment_approved', {
      kind: terms.kind,
      amountMinor: terms.amountMinor.toString(),
      ledgerTransactionId,
    });
  }

  /** PROPOSED → REJECTED by a different person. */
  async reject(
    tx: TransactionClient,
    input: AdjustmentStep & { reason: string },
    actor: AdjustmentActor,
  ): Promise<void> {
    const reason = reasonOf(input.reason);
    const row = await this.locked(tx, input.adjustmentId);
    if (row.status !== 'PROPOSED') {
      throw conflict('ADJUSTMENT_STATE', 'This adjustment was already decided.');
    }
    if (row.proposedBy === actor.userId) {
      throw fourEyes('A different person must reject this adjustment.');
    }
    this.assertVersion(row, input);
    await tx.ledgerAdjustment.updateMany({
      where: { id: row.id },
      data: {
        status: 'REJECTED',
        rejectedBy: actor.userId,
        rejectReason: reason,
        decidedAt: new Date(),
        version: { increment: 1 },
      },
    });
    await this.record(tx, actor, row.id, 'ledger.adjustment_rejected');
  }

  /** Open proposals past their expiry time, oldest first. */
  async expiredProposals(limit: number): Promise<string[]> {
    const rows = await this.prisma.ledgerAdjustment.findMany({
      where: { status: 'PROPOSED', expiresAt: { lt: new Date() } },
      orderBy: { expiresAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** PROPOSED → EXPIRED in its own transaction, with the same locks as any other transition. */
  expire(adjustmentId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.locked(tx, adjustmentId);
      if (row.status !== 'PROPOSED' || row.expiresAt >= new Date()) return false;
      await tx.ledgerAdjustment.updateMany({
        where: { id: row.id },
        data: { status: 'EXPIRED', decidedAt: new Date(), version: { increment: 1 } },
      });
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'ledger.adjustment_expired',
          resourceType: 'ledger_adjustment',
          resourceId: row.id,
        },
        tx,
      );
      return true;
    });
  }

  async get(adjustmentId: string): Promise<AdjustmentView> {
    const row = await this.prisma.ledgerAdjustment.findUnique({ where: { id: adjustmentId } });
    if (!row) throw notFound();
    const names = await this.partyNames.lookup([row]);
    return this.view(row, names);
  }

  async list(
    query: AdjustmentQuery,
  ): Promise<{ items: AdjustmentView[]; nextCursor: string | null }> {
    const rows = await this.prisma.ledgerAdjustment.findMany({
      where: {
        status: query.status,
        marketId: query.marketId,
        partyId: query.partyId,
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const names = await this.partyNames.lookup(page);
    return {
      items: page.map((r) => this.view(r, names)),
      nextCursor: rows.length > query.limit ? page[page.length - 1]!.id : null,
    };
  }

  // ── terms ─────────────────────────────────────────────────────────────────

  /** A template's terms; at approval the same checks run again against the books as they are. */
  private async templateTerms(
    tx: TransactionClient,
    id: string,
    input: ProposeAdjustmentInput,
    reason: string,
    stage: 'PROPOSE' | 'APPROVE',
  ): Promise<AdjustmentTerms> {
    if (input.kind === REVERSAL_ADJUSTMENT || !isTemplate(input.kind)) {
      throw rule('ADJUSTMENT_TEMPLATE_UNKNOWN', 'Unknown adjustment template.');
    }
    const template = TEMPLATE_SPECS[input.kind];
    if (template.gate !== null || template.ruleKey === null) {
      throw rule(
        'ADJUSTMENT_TEMPLATE_GATED',
        template.gate === 'NO_ACCOUNT'
          ? 'This template has no approved account to post to.'
          : 'This template is not approved yet.',
      );
    }
    if (!input.marketId || !input.partyId || input.amountMinor === undefined) {
      throw new DomainError('INVALID_INPUT', 'ADJUSTMENT_TERMS_REQUIRED', 'Terms are incomplete.', [
        { field: 'marketId, partyId, amountMinor', issue: 'required for a template' },
      ]);
    }
    if (input.amountMinor <= 0n || input.amountMinor > MAX_AMOUNT_MINOR) {
      throw rule('ADJUSTMENT_AMOUNT_INVALID', 'The amount must be positive and within the limit.');
    }
    const market = await tx.market.findUnique({
      where: { id: input.marketId },
      select: { currencyCode: true },
    });
    if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    await this.assertParty(tx, template.partyType, input.partyId, input.marketId);
    // A goodwill credit is courier pay. Recovering an older platform debt stays possible.
    if (
      input.kind === 'COURIER_GOODWILL_CREDIT' &&
      !(await this.couriers.get().paidByPlatform(input.partyId, tx))
    ) {
      throw rule(
        'MERCHANT_COURIER_NOT_PAID_BY_PLATFORM',
        'A merchant courier is paid by their merchant, not by the platform.',
      );
    }

    if (input.kind === 'COURIER_RECEIVABLE_RECOVERY') {
      await this.assertRecoverable(tx, {
        partyId: input.partyId,
        marketId: input.marketId,
        currency: market.currencyCode,
        amountMinor: input.amountMinor,
        // At approval this proposal's own amount is already among the open ones.
        excludeId: stage === 'APPROVE' ? id : undefined,
        countOpen: stage === 'PROPOSE',
      });
    }
    const latest = currentVersion(template.ruleKey);
    if (!latest) throw rule('ADJUSTMENT_TEMPLATE_GATED', 'This template has no posting rule.');
    return {
      id,
      marketId: input.marketId,
      currency: market.currencyCode,
      kind: input.kind,
      ruleVersion: latest.version,
      partyType: template.partyType,
      partyId: input.partyId,
      amountMinor: input.amountMinor,
      reversesTransactionId: null,
      reason,
      evidenceFileId: input.evidenceFileId ?? null,
    };
  }

  private async reversalTerms(
    tx: TransactionClient,
    id: string,
    input: ProposeAdjustmentInput,
    reason: string,
  ): Promise<AdjustmentTerms> {
    if (!input.reversesTransactionId) {
      throw new DomainError('INVALID_INPUT', 'ADJUSTMENT_TERMS_REQUIRED', 'Terms are incomplete.', [
        { field: 'reversesTransactionId', issue: 'required for a reversal' },
      ]);
    }
    await this.lockReversalScope(tx, input.reversesTransactionId);
    const original = await this.assertReversible(tx, input.reversesTransactionId);
    if (
      await tx.ledgerAdjustment.findFirst({
        where: {
          reversesTransactionId: original.id,
          status: { in: ['PROPOSED', 'APPROVED'] },
        },
        select: { id: true },
      })
    ) {
      throw conflict('ADJUSTMENT_REVERSAL_PENDING', 'A reversal of this posting is already open.');
    }
    const currency = original.lines[0]!.currency;
    return {
      id,
      marketId: original.marketId!,
      currency,
      kind: REVERSAL_ADJUSTMENT,
      ruleVersion: null,
      partyType: null,
      partyId: null,
      amountMinor: original.lines
        .filter((l) => l.direction === 'DEBIT')
        .reduce((sum, l) => sum + l.amountMinor, 0n),
      reversesTransactionId: original.id,
      reason,
      evidenceFileId: input.evidenceFileId ?? null,
    };
  }

  /** Terms rebuilt from a stored row, to compare with the hash that was approved. */
  private termsOf(row: Row): AdjustmentTerms {
    return {
      id: row.id,
      marketId: row.marketId,
      currency: row.currency,
      kind: (row.template ?? REVERSAL_ADJUSTMENT) as AdjustmentKind,
      ruleVersion: row.ruleVersion,
      partyType: row.partyType as PartyType | null,
      partyId: row.partyId,
      amountMinor: row.amountMinor,
      reversesTransactionId: row.reversesTransactionId,
      reason: row.reason,
      evidenceFileId: row.evidenceFileId,
    };
  }

  // ── posting ───────────────────────────────────────────────────────────────

  private async postTemplate(
    tx: TransactionClient,
    row: Row,
    terms: AdjustmentTerms,
  ): Promise<string> {
    // The books and the policies as they are now, not as they were when proposed.
    const checked = await this.templateTerms(
      tx,
      row.id,
      {
        kind: terms.kind,
        marketId: terms.marketId,
        partyId: terms.partyId!,
        amountMinor: terms.amountMinor,
        reason: terms.reason,
        evidenceFileId: terms.evidenceFileId ?? undefined,
      },
      terms.reason,
      'APPROVE',
    );
    if (checked.ruleVersion !== row.ruleVersion) {
      throw conflict(
        'ADJUSTMENT_RULE_CHANGED',
        'The posting rule changed since this was proposed; propose it again.',
      );
    }
    const spec = TEMPLATE_SPECS[checked.kind as keyof typeof TEMPLATE_SPECS];
    const posted = await this.posting.record(tx, {
      rule: spec.ruleKey!,
      sourceId: row.id,
      marketId: row.marketId,
      currency: row.currency,
      input: { partyId: terms.partyId, amountMinor: terms.amountMinor },
      description: `Ledger adjustment ${terms.kind}`,
      metadata: { adjustmentId: row.id, template: terms.kind },
    });
    if (!posted || posted.replayed) {
      throw conflict('ADJUSTMENT_ALREADY_POSTED', 'This adjustment was already posted.');
    }
    return posted.transactionId;
  }

  private async postReversal(
    tx: TransactionClient,
    row: Row,
    terms: AdjustmentTerms,
  ): Promise<string> {
    const originalId = terms.reversesTransactionId!;
    await this.lockReversalScope(tx, originalId);
    await this.assertReversible(tx, originalId);
    const reversed = await this.ledger.reverse(tx, {
      transactionId: originalId,
      reason: row.reason,
    });
    // A replay means the posting was already reversed by another path: this proposal did nothing.
    if (reversed.replayed) {
      throw conflict('ADJUSTMENT_ALREADY_REVERSED', 'This posting was already reversed.');
    }
    return reversed.transactionId;
  }

  /** A posting a manual reversal may undo (§3.1 REVERSAL). */
  private async assertReversible(tx: TransactionClient, transactionId: string) {
    const original = await this.ledger.getTransaction(transactionId, tx);
    if (!original) {
      throw new DomainError(
        'NOT_FOUND',
        'LEDGER_TRANSACTION_NOT_FOUND',
        'Ledger transaction not found.',
      );
    }
    if (original.marketId === null) {
      throw rule(
        'LEDGER_MARKET_REQUIRED',
        'Postings recorded before markets existed cannot be reversed through the service.',
      );
    }
    if (original.reversesId !== null) {
      throw rule(
        'ADJUSTMENT_REVERSAL_OF_REVERSAL',
        'A reversal cannot be reversed; post the corrected business event instead.',
      );
    }
    if (original.reversedById !== null) {
      throw conflict('ADJUSTMENT_ALREADY_REVERSED', 'This posting was already reversed.');
    }
    if (isSettlementOwned(original)) {
      throw rule(
        'ADJUSTMENT_SETTLEMENT_OWNED',
        'Settlement and payout postings are reversed only through their own workflow.',
      );
    }
    // An allow-list: a business posting belongs to its owning module (a refund, a cash review, an
    // accrual), whose own state a ledger-only reversal would leave behind.
    if (!isReversibleByAdjustment(original)) {
      throw rule(
        'ADJUSTMENT_NOT_REVERSIBLE',
        'Only the posting of an authorised adjustment can be reversed here; business postings are corrected through their own workflow.',
      );
    }
    await this.assertNoNegativeReceivable(tx, original.id);
    return original;
  }

  // ── guards ────────────────────────────────────────────────────────────────

  private assertListed(enabled: readonly string[], kind: string): void {
    if (!enabled.includes(kind)) {
      throw rule('ADJUSTMENT_TEMPLATE_DISABLED', 'This adjustment is not enabled.');
    }
  }

  private async assertParty(
    tx: TransactionClient,
    partyType: PartyType,
    partyId: string,
    marketId: string,
  ): Promise<void> {
    const market =
      partyType === 'MERCHANT'
        ? await this.merchants.merchantMarket(partyId, tx)
        : await this.couriers.get().marketOf(partyId, tx);
    if (market !== marketId) {
      throw new DomainError(
        'NOT_FOUND',
        'ADJUSTMENT_PARTY_NOT_FOUND',
        'That party does not exist in this market.',
      );
    }
  }

  /**
   * D-038: debt is never deducted automatically. A recovery needs the market's offset policy on and
   * is capped by the courier's receivable, which only an approved cash review creates. Open
   * proposals count against the cap when proposing, and the books are re-read under the party lock
   * when approving, so two proposals cannot together recover more than is owed.
   */
  private async assertRecoverable(
    tx: TransactionClient,
    t: {
      partyId: string;
      marketId: string;
      currency: string;
      amountMinor: bigint;
      excludeId?: string;
      countOpen: boolean;
    },
  ): Promise<void> {
    const offset = await this.policies.get(
      'settlement.courier_receivable_offset',
      { marketId: t.marketId },
      tx,
    );
    if (!offset?.enabled) {
      throw rule(
        'ADJUSTMENT_COURIER_OFFSET_DISABLED',
        'Recovering courier debt from earnings is not enabled for this market.',
      );
    }
    await this.lockParty(tx, 'COURIER', t.partyId, t.marketId);
    const receivable = await this.ledger.balanceOf(
      {
        code: 'courier_receivable',
        ownerType: 'COURIER',
        ownerId: t.partyId,
        marketId: t.marketId,
        currency: t.currency,
      },
      tx,
    );
    let open = 0n;
    if (t.countOpen) {
      const sum = await tx.ledgerAdjustment.aggregate({
        where: {
          template: 'COURIER_RECEIVABLE_RECOVERY',
          partyId: t.partyId,
          marketId: t.marketId,
          status: 'PROPOSED',
          // An expired proposal the job has not closed yet is not an open claim on the debt.
          expiresAt: { gt: new Date() },
          id: t.excludeId ? { not: t.excludeId } : undefined,
        },
        _sum: { amountMinor: true },
      });
      open = sum._sum.amountMinor ?? 0n;
    }
    // Cash the courier is handing over for the same debt is not deducted from earnings too.
    const paying = await this.repayments.get().pending(t.partyId, t.marketId, tx);
    if (t.amountMinor > receivable - open - paying) {
      throw rule(
        'ADJUSTMENT_ABOVE_RECEIVABLE',
        'The amount is above what this courier owes after review.',
      );
    }
    // Only earnings no statement has claimed can still be recovered from.
    const unclaimed = await this.settlementReader.unclaimedEntries(
      tx,
      {
        marketId: t.marketId,
        currency: t.currency,
        ownerType: 'COURIER',
        codes: ['courier_payable'],
      },
      t.partyId,
      new Date(),
    );
    const earnings = unclaimed.reduce(
      (sum, e) => sum + (e.side === 'CREDIT' ? e.amountMinor : -e.amountMinor),
      0n,
    );
    if (t.amountMinor > earnings - open) {
      throw rule(
        'ADJUSTMENT_ABOVE_EARNINGS',
        "The amount is above the courier's earnings that no statement has taken yet.",
      );
    }
  }

  /** Terms must match the kind: a reversal names a posting only, a template never does. */
  private assertFits(input: ProposeAdjustmentInput): void {
    const misfit =
      input.kind === REVERSAL_ADJUSTMENT
        ? ['marketId', 'partyId', 'amountMinor'].filter(
            (f) => input[f as 'marketId' | 'partyId' | 'amountMinor'] !== undefined,
          )
        : input.reversesTransactionId !== undefined
          ? ['reversesTransactionId']
          : [];
    if (misfit.length > 0) {
      throw new DomainError(
        'INVALID_INPUT',
        'ADJUSTMENT_TERMS_MISMATCH',
        'These fields do not belong to this kind of adjustment.',
        misfit.map((field) => ({ field, issue: 'not allowed for this kind' })),
      );
    }
  }

  private async assertEvidence(fileId: string, uploaderId: string): Promise<void> {
    if (!(await this.files.isAttachable('LEDGER_ADJUSTMENT_EVIDENCE', fileId, uploaderId))) {
      throw new DomainError(
        'RULE_VIOLATION',
        'EVIDENCE_NOT_ATTACHABLE',
        'Attach a finished evidence file that you uploaded.',
        [{ field: 'evidenceFileId', issue: 'a READY LEDGER_ADJUSTMENT_EVIDENCE upload of yours' }],
      );
    }
  }

  /** A reversal must not take a party's receivable below zero (it would invent a payable). */
  private async assertNoNegativeReceivable(
    tx: TransactionClient,
    transactionId: string,
  ): Promise<void> {
    const entries = await tx.ledgerEntry.findMany({
      where: {
        transactionId,
        account: { code: { in: ['merchant_receivable', 'courier_receivable'] } },
      },
      select: { accountId: true, direction: true, amountMinor: true },
    });
    const delta = new Map<string, bigint>();
    for (const e of entries) {
      // The reversal posts the opposite side; a receivable's normal side is the debit.
      const change = e.direction === 'DEBIT' ? -e.amountMinor : e.amountMinor;
      delta.set(e.accountId, (delta.get(e.accountId) ?? 0n) + change);
    }
    for (const [accountId, change] of delta) {
      if (change >= 0n) continue;
      const { balanceMinor } = await this.ledger.balance(accountId, tx);
      if (balanceMinor + change < 0n) {
        throw rule(
          'ADJUSTMENT_REVERSAL_NEGATIVE_RECEIVABLE',
          'Reversing this posting would leave a negative receivable.',
        );
      }
    }
  }

  // ── locks and plumbing ────────────────────────────────────────────────────

  private async lockParty(
    tx: TransactionClient,
    partyType: PartyType,
    partyId: string,
    marketId: string,
  ): Promise<void> {
    await lockPartyBooks(tx, partyType, partyId, marketId);
  }

  /**
   * A reversal takes the lock of every merchant and courier whose accounts the original touched
   * (sorted, so two reversals never wait on each other in opposite orders), then its own. The
   * original's rows are immutable, so they are safe to read before the locks.
   */
  private async lockReversalScope(tx: TransactionClient, transactionId: string): Promise<void> {
    const original = await tx.ledgerTransaction.findUnique({
      where: { id: transactionId },
      select: { marketId: true },
    });
    if (original) {
      const entries = await tx.ledgerEntry.findMany({
        where: { transactionId },
        select: { account: { select: { ownerType: true, ownerId: true } } },
      });
      const owners = [
        ...new Set(
          entries.flatMap(({ account }) =>
            (account.ownerType === 'MERCHANT' || account.ownerType === 'COURIER') && account.ownerId
              ? [`${account.ownerType}:${account.ownerId}`]
              : [],
          ),
        ),
      ].sort();
      for (const owner of owners) {
        const [type, id] = owner.split(':') as [PartyType, string];
        await this.lockParty(tx, type, id, original.marketId ?? 'none');
      }
    }
    await this.lockReversal(tx, transactionId);
  }

  private async lockReversal(tx: TransactionClient, transactionId: string): Promise<void> {
    const key = `ledger.adjustment:reversal:${transactionId}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
  }

  /** The §7.1 lock order for an existing adjustment: its party or reversal lock, then the row. */
  private async locked(tx: TransactionClient, adjustmentId: string) {
    const scope = await tx.ledgerAdjustment.findUnique({
      where: { id: adjustmentId },
      select: { marketId: true, partyType: true, partyId: true, reversesTransactionId: true },
    });
    if (!scope) throw notFound();
    if (scope.reversesTransactionId) await this.lockReversalScope(tx, scope.reversesTransactionId);
    else await this.lockParty(tx, scope.partyType as PartyType, scope.partyId!, scope.marketId);
    await tx.$queryRaw`
      SELECT id::text FROM ledger_adjustments WHERE id = ${adjustmentId}::uuid FOR UPDATE`;
    return this.loadRow(tx, adjustmentId);
  }

  private loadRow(tx: TransactionClient, id: string) {
    return tx.ledgerAdjustment.findUniqueOrThrow({ where: { id } });
  }

  private assertVersion(row: { version: number }, input: AdjustmentStep): void {
    if (row.version !== input.expectedVersion) {
      throw conflict('ADJUSTMENT_VERSION_CONFLICT', 'The adjustment changed since it was read.');
    }
  }

  private view(row: Row, names: ReadonlyMap<string, string>): AdjustmentView {
    return {
      id: row.id,
      marketId: row.marketId,
      currency: row.currency,
      kind: (row.template ?? REVERSAL_ADJUSTMENT) as AdjustmentKind,
      ruleVersion: row.ruleVersion,
      partyType: row.partyType as PartyType | null,
      partyId: row.partyId,
      partyName: PartyNames.nameOf(names, row),
      amountMinor: row.amountMinor.toString(),
      reversesTransactionId: row.reversesTransactionId,
      reason: row.reason,
      evidenceFileId: row.evidenceFileId,
      status: row.status as AdjustmentStatus,
      proposedBy: row.proposedBy,
      approvedBy: row.approvedBy,
      rejectedBy: row.rejectedBy,
      rejectReason: row.rejectReason,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      approvalHash: row.approvalHash,
      expiresAt: row.expiresAt.toISOString(),
      ledgerTransactionId: row.ledgerTransactionId,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** Audit rows carry ids, the kind and the amount only: never the reason or the evidence file. */
  private record(
    tx: TransactionClient,
    actor: AdjustmentActor,
    adjustmentId: string,
    action: string,
    metadata?: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'ledger_adjustment',
        resourceId: adjustmentId,
        requestId: actor.requestId,
        metadata,
      },
      tx,
    );
  }
}
