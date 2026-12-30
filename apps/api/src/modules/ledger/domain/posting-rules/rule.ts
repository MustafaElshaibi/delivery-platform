import type { ZodType } from 'zod';
import type { AccountCode } from '../account-catalogue.js';
import type { LedgerSide } from '../posting-rules.js';

/**
 * A posting rule (ADR-0038, settlement-lifecycle §2.1). Framework-free and pure: amounts in
 * (bigint minor units), lines out. A rule's version is immutable; a changed output is a new version.
 */

export type RuleReview =
  | { readonly status: 'DEVELOPMENT' }
  | { readonly status: 'ACCOUNTING_APPROVED'; readonly ref: string; readonly date: string };

/**
 * D-055: what the production gate does with a rule no accountant has approved. Every rule declares
 * it. `ALWAYS_POSTS`: the entry records money that has already moved (the provider took it, a
 * courier, office or bank holds or paid it), or is written in the same transaction as such an
 * entry, so refusing it would leave that money out of the books. `NEEDS_APPROVAL`: a business
 * posting that can wait; its whole business change is refused until the rule is approved.
 */
export const PRODUCTION_GATES = ['ALWAYS_POSTS', 'NEEDS_APPROVAL'] as const;
export type ProductionGate = (typeof PRODUCTION_GATES)[number];

/** One line of a rule's output: the account by code and owner, the side and a positive amount. */
export interface RuleLine {
  readonly code: AccountCode;
  /** The merchant or courier the account belongs to; null for platform accounts. */
  readonly ownerId: string | null;
  readonly side: LedgerSide;
  readonly amountMinor: bigint;
}

export interface GoldenExample<I> {
  readonly name: string;
  readonly input: I;
  /** Decimal places of the example's currency, used only to render the listing. */
  readonly currencyExponent: number;
  readonly lines: readonly RuleLine[];
}

export interface PostingRule<I> {
  /** e.g. `cash.delivery_collected.platform_courier`. */
  readonly key: string;
  /** 1, 2, …; a new version is a new object. */
  readonly version: number;
  /** Ledger kind: part of the permanent idempotency key. */
  readonly kind: string;
  /** Ledger source_type: part of the permanent idempotency key. */
  readonly sourceType: string;
  /** The only account codes the rule may emit. */
  readonly accounts: readonly AccountCode[];
  readonly review: RuleReview;
  readonly productionGate: ProductionGate;
  readonly input: ZodType<I>;
  /** Pure. Parses its input with `input` first, so a non-bigint amount is rejected. */
  build(input: unknown): RuleLine[];
  readonly examples: readonly GoldenExample<I>[];
}

export type AnyPostingRule = PostingRule<unknown>;

export interface RuleDefinition<I> extends Omit<PostingRule<I>, 'build'> {
  build(input: I): RuleLine[];
}

/** Freezes a rule and makes `build` validate its input against the rule's schema first. */
export function defineRule<I>(definition: RuleDefinition<I>): PostingRule<I> {
  const impl = definition.build;
  return Object.freeze({
    ...definition,
    accounts: Object.freeze([...definition.accounts]),
    examples: Object.freeze(definition.examples.map((e) => Object.freeze(e))),
    build: (raw: unknown) => impl(definition.input.parse(raw)),
  });
}

/** A line, omitted when the amount is zero (rules never emit zero lines). */
export function line(
  code: AccountCode,
  ownerId: string | null,
  side: LedgerSide,
  amountMinor: bigint,
): RuleLine[] {
  return amountMinor > 0n ? [{ code, ownerId, side, amountMinor }] : [];
}
