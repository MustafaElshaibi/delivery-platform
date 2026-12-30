import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { ZodError } from 'zod';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { catalogueAccount } from '../domain/account-catalogue.js';
import type { PostingLine } from '../domain/posting-rules.js';
import {
  currentVersion,
  POSTING_RULES,
  ruleFor,
  validatePostingRegistry,
} from '../domain/posting-rules/registry.js';
import type { AnyPostingRule } from '../domain/posting-rules/rule.js';
import { CashDrawer } from './cash-drawer.js';
import { LedgerService, type LedgerMetadata, type PostingResult } from './ledger.service.js';

/** The rule registry, injectable so a test can deploy a later version or a broken rule. */
export const POSTING_RULE_REGISTRY = Symbol('POSTING_RULE_REGISTRY');

/**
 * Production gate (settlement-lifecycle §8.3, D-055). It refuses a first posting of a rule for a
 * market; `LedgerModule` binds `productionPostingGate`. A replay of an existing posting is never
 * refused. Without a binding (a test that builds this service alone) everything is allowed.
 */
export const POSTING_RULE_GATE = Symbol('POSTING_RULE_GATE');
export interface PostingRuleGate {
  allows(rule: AnyPostingRule, marketId: string): boolean;
}

export interface RecordPostingInput {
  /** Rule key; the version is resolved here (the stored one on replay, else the current one). */
  rule: string;
  sourceId: string;
  marketId: string;
  currency: string;
  /** The rule's business input (validated against the rule's schema). */
  input: unknown;
  description?: string;
  metadata?: LedgerMetadata;
}

/**
 * The ledger's public posting API (ADR-0038, settlement-lifecycle §2.4). Runs in the caller's
 * transaction: no outbox hop and no posting job.
 */
@Injectable()
export class PostingService implements OnModuleInit {
  private readonly rules: readonly AnyPostingRule[];

  constructor(
    private readonly ledger: LedgerService,
    @Optional() @Inject(POSTING_RULE_REGISTRY) rules?: readonly AnyPostingRule[],
    @Optional() @Inject(POSTING_RULE_GATE) private readonly gate?: PostingRuleGate,
    @Optional() @Inject(CashDrawer) private readonly drawer?: CashDrawer,
  ) {
    this.rules = rules ?? POSTING_RULES;
  }

  /** A broken rule throws here, so the process does not start. */
  onModuleInit(): void {
    validatePostingRegistry(this.rules);
  }

  /** Which of these sources already have a posting of this kind. */
  async postedSources(
    tx: TransactionClient,
    sourceType: string,
    kind: string,
    sourceIds: readonly string[],
  ): Promise<Set<string>> {
    const rows = await tx.ledgerTransaction.findMany({
      where: { sourceType, kind, sourceId: { in: [...sourceIds] } },
      select: { sourceId: true },
    });
    return new Set(rows.map((r) => r.sourceId));
  }

  /** Whether the gate would let a new posting of this rule through (D-055). */
  allows(ruleKey: string, marketId: string): boolean {
    const rule = currentVersion(ruleKey, this.rules);
    if (!rule) return false;
    return !this.gate || this.gate.allows(rule, marketId);
  }

  /** The key of the rule that posted this source and kind; null when nothing was posted. */
  async postedRule(
    tx: TransactionClient,
    sourceType: string,
    kind: string,
    sourceId: string,
  ): Promise<string | null> {
    const row = await tx.ledgerTransaction.findUnique({
      where: { sourceType_sourceId_kind: { sourceType, sourceId, kind } },
      select: { ruleKey: true },
    });
    return row?.ruleKey ?? null;
  }

  /** Returns null when the rule produced no lines (nothing to post). */
  async record(tx: TransactionClient, p: RecordPostingInput): Promise<PostingResult | null> {
    const latest = currentVersion(p.rule, this.rules);
    if (!latest) {
      throw new DomainError('NOT_FOUND', 'POSTING_RULE_UNKNOWN', `Unknown posting rule ${p.rule}.`);
    }
    const market = await tx.market.findUnique({
      where: { id: p.marketId },
      select: { currencyCode: true },
    });
    if (!market) {
      throw new DomainError('NOT_FOUND', 'LEDGER_MARKET_NOT_FOUND', 'Market not found.');
    }
    if (market.currencyCode !== p.currency) {
      throw new DomainError(
        'RULE_VIOLATION',
        'LEDGER_CURRENCY_MISMATCH',
        'The posting currency differs from the market currency.',
      );
    }

    const rule = await this.resolve(tx, latest, p.sourceId);
    let built;
    try {
      built = rule.build(p.input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new DomainError(
          'INVALID_INPUT',
          'POSTING_RULE_INPUT_INVALID',
          'The posting input is not valid for the rule.',
          error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
        );
      }
      throw error;
    }
    if (built.length === 0) return null;
    // Thrown inside the caller's transaction, so its business change rolls back with it.
    if (
      this.gate &&
      !this.gate.allows(rule, p.marketId) &&
      !(await this.isPosted(tx, rule, p.sourceId))
    ) {
      throw new DomainError(
        'RULE_VIOLATION',
        'POSTING_RULE_NOT_APPROVED',
        'This posting rule has not been approved for this market.',
        [{ field: 'postingRule', issue: rule.key }],
      );
    }
    const out = built
      .filter((l) => l.code === 'platform_cash' && l.side === 'CREDIT')
      .reduce((sum, l) => sum + l.amountMinor, 0n);
    if (out > 0n && this.drawer && !(await this.isPosted(tx, rule, p.sourceId))) {
      await this.drawer.assertCovers(tx, {
        marketId: p.marketId,
        currency: p.currency,
        amountMinor: out,
      });
    }

    const lines: PostingLine[] = [];
    for (const l of built) {
      const definition = catalogueAccount(l.code);
      if (!definition) {
        throw new Error(`Posting rule account ${l.code} is not in the chart`);
      }
      const account = await this.ledger.ensureAccount(tx, {
        code: l.code,
        ownerType: definition.owner,
        ownerId: definition.owner === 'PLATFORM' ? null : l.ownerId,
        currency: p.currency,
        marketId: p.marketId,
        normalSide: definition.normalSide,
      });
      lines.push({
        accountId: account.id,
        direction: l.side,
        amountMinor: l.amountMinor,
        currency: p.currency,
      });
    }
    return this.ledger.post(tx, {
      kind: rule.kind,
      sourceType: rule.sourceType,
      sourceId: p.sourceId,
      marketId: p.marketId,
      lines,
      description: p.description,
      metadata: p.metadata,
      rule: { key: rule.key, version: rule.version },
    });
  }

  /** A replay moves nothing, so it needs no cover. */
  private async isPosted(tx: TransactionClient, rule: AnyPostingRule, sourceId: string) {
    return this.ledger.hasPosting(rule.kind, rule.sourceType, sourceId, tx);
  }

  /**
   * A replay uses the rule version stored with the existing posting (null columns mean version
   * 1); a first posting uses the current version. A posting already recorded by another rule of
   * the same kind is a conflict.
   */
  private async resolve(
    tx: TransactionClient,
    latest: AnyPostingRule,
    sourceId: string,
  ): Promise<AnyPostingRule> {
    const stored = await tx.ledgerTransaction.findUnique({
      where: {
        sourceType_sourceId_kind: {
          sourceType: latest.sourceType,
          sourceId,
          kind: latest.kind,
        },
      },
      select: { ruleKey: true, ruleVersion: true },
    });
    if (!stored) return latest;
    const key = stored.ruleKey ?? latest.key;
    const version = stored.ruleVersion ?? 1;
    if (key !== latest.key) {
      throw new DomainError(
        'CONFLICT',
        'LEDGER_POSTING_CONFLICT',
        'A different posting was already recorded for this source and kind.',
      );
    }
    const rule = ruleFor(key, version, this.rules);
    if (!rule) {
      throw new Error(`Stored posting rule ${key}@v${version} is not in the registry.`);
    }
    return rule;
  }
}
