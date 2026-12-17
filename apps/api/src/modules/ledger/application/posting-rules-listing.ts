import { formatMinor } from '../domain/report-format.js';
import { currentVersion, POSTING_RULES } from '../domain/posting-rules/registry.js';
import type { AnyPostingRule } from '../domain/posting-rules/rule.js';

export interface PostingRuleListing {
  key: string;
  version: number;
  /** True for the version a first posting uses. */
  current: boolean;
  kind: string;
  sourceType: string;
  accounts: string[];
  review: {
    status: 'DEVELOPMENT' | 'ACCOUNTING_APPROVED';
    ref: string | null;
    date: string | null;
  };
  examples: {
    name: string;
    input: Record<string, string>;
    lines: {
      code: string;
      ownerId: string | null;
      side: 'DEBIT' | 'CREDIT';
      amountMinor: string;
      amount: string;
    }[];
  }[];
}

/** Bigints are rendered as decimal strings; everything else as its JSON text. */
const text = (v: unknown): string =>
  typeof v === 'bigint'
    ? v.toString()
    : typeof v === 'string'
      ? v
      : JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? x.toString() : x));

/** The running rules, for accounting review (settlement-lifecycle §2.5). */
export function listPostingRules(
  rules: readonly AnyPostingRule[] = POSTING_RULES,
): PostingRuleListing[] {
  return [...rules]
    .sort((a, b) => a.key.localeCompare(b.key) || a.version - b.version)
    .map((r) => ({
      key: r.key,
      version: r.version,
      current: currentVersion(r.key, rules)?.version === r.version,
      kind: r.kind,
      sourceType: r.sourceType,
      accounts: [...r.accounts],
      review:
        r.review.status === 'ACCOUNTING_APPROVED'
          ? { status: r.review.status, ref: r.review.ref, date: r.review.date }
          : { status: 'DEVELOPMENT', ref: null, date: null },
      examples: r.examples.map((e) => ({
        name: e.name,
        input: Object.fromEntries(
          Object.entries(e.input as Record<string, unknown>).map(([k, v]) => [k, text(v)]),
        ),
        lines: e.lines.map((l) => ({
          code: l.code,
          ownerId: l.ownerId,
          side: l.side,
          amountMinor: l.amountMinor.toString(),
          amount: formatMinor(l.amountMinor, e.currencyExponent),
        })),
      })),
    }));
}
