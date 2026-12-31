import { ACCOUNT_CATALOGUE } from '../account-catalogue.js';
import { MAX_AMOUNT_MINOR } from '../posting-rules.js';
import { type AnyPostingRule, PRODUCTION_GATES, type RuleLine } from './rule.js';

const IDENTIFIER = /^[a-z][a-z0-9_.]{1,99}$/;

/** Canonical text of lines (order does not matter to the ledger), for exact golden comparison. */
export const linesText = (lines: readonly RuleLine[]): string =>
  lines
    .map((l) => `${l.side} ${l.code} ${l.ownerId ?? '-'} ${l.amountMinor}`)
    .sort()
    .join('\n');

/** The problems found in a set of rules; empty when the registry is sound. */
export function registryProblems(rules: readonly AnyPostingRule[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const kindSource = new Map<string, string>();

  for (const rule of rules) {
    const id = `${rule.key}@v${rule.version}`;
    if (seen.has(id)) problems.push(`${id}: duplicate (key, version)`);
    seen.add(id);
    if (!IDENTIFIER.test(rule.key)) problems.push(`${id}: key is not a valid identifier`);
    if (!Number.isInteger(rule.version) || rule.version < 1) {
      problems.push(`${id}: version must be an integer ≥ 1`);
    }
    if (!IDENTIFIER.test(rule.kind)) problems.push(`${id}: kind is not a valid identifier`);
    if (!IDENTIFIER.test(rule.sourceType)) {
      problems.push(`${id}: source type is not a valid identifier`);
    }
    const known = kindSource.get(rule.kind);
    if (known !== undefined && known !== rule.sourceType) {
      problems.push(
        `${id}: kind ${rule.kind} maps to source types ${known} and ${rule.sourceType}`,
      );
    }
    kindSource.set(rule.kind, rule.sourceType);

    if (!PRODUCTION_GATES.includes(rule.productionGate)) {
      problems.push(`${id}: the production gate side is not declared (D-055)`);
    }
    if (rule.review.status === 'ACCOUNTING_APPROVED' && !rule.review.ref.trim()) {
      problems.push(`${id}: an approved rule must cite its approval reference`);
    }
    for (const code of rule.accounts) {
      if (!(code in ACCOUNT_CATALOGUE)) problems.push(`${id}: account ${code} is not in the chart`);
    }
    if (rule.examples.length === 0) problems.push(`${id}: no golden example`);

    for (const example of rule.examples) {
      const where = `${id} example "${example.name}"`;
      let built: RuleLine[];
      try {
        built = rule.build(example.input);
      } catch (error) {
        problems.push(`${where}: build failed (${error instanceof Error ? error.message : error})`);
        continue;
      }
      if (linesText(built) !== linesText(example.lines)) {
        problems.push(`${where}: output differs from the frozen lines`);
      }
      problems.push(...lineProblems(where, built, rule));
    }
  }
  return problems;
}

/** Shape checks that hold for every output of a rule. */
export function lineProblems(where: string, lines: readonly RuleLine[], rule: AnyPostingRule) {
  const problems: string[] = [];
  let debit = 0n;
  let credit = 0n;
  for (const l of lines) {
    const definition = ACCOUNT_CATALOGUE[l.code as keyof typeof ACCOUNT_CATALOGUE];
    if (!rule.accounts.includes(l.code))
      problems.push(`${where}: ${l.code} is not a declared account`);
    if (
      typeof l.amountMinor !== 'bigint' ||
      l.amountMinor <= 0n ||
      l.amountMinor > MAX_AMOUNT_MINOR
    ) {
      problems.push(`${where}: ${l.code} amount must be a positive bigint`);
      continue;
    }
    if (definition) {
      if (definition.owner === 'PLATFORM' && l.ownerId !== null) {
        problems.push(`${where}: platform account ${l.code} cannot have an owner`);
      }
      if (definition.owner !== 'PLATFORM' && !l.ownerId) {
        problems.push(`${where}: ${definition.owner} account ${l.code} needs an owner`);
      }
    }
    if (l.side === 'DEBIT') debit += l.amountMinor;
    else credit += l.amountMinor;
  }
  if (lines.length > 0 && debit !== credit)
    problems.push(`${where}: debits ${debit} ≠ credits ${credit}`);
  return problems;
}

/** Throws (and so stops the process at startup) when any rule is broken. */
export function assertRegistryValid(rules: readonly AnyPostingRule[]): void {
  const problems = registryProblems(rules);
  if (problems.length > 0) {
    throw new Error(`Posting-rule registry is invalid:\n- ${problems.join('\n- ')}`);
  }
}
