/**
 * Public contract of the ledger module (AGENTS.md §2). Other modules post through LedgerService
 * inside their own business transaction; they never touch the ledger tables directly.
 */
export {
  type AccountBalance,
  type LedgerAccountView,
  type LedgerMetadata,
  LedgerService,
  type LedgerTransactionView,
  type PostingInput,
  type PostingResult,
} from './application/ledger.service.js';
export type {
  AccountSpec,
  LedgerOwnerType,
  LedgerSide,
  PostingLine,
} from './domain/posting-rules.js';
export { ACCOUNT_CATALOGUE, catalogueAccount } from './domain/account-catalogue.js';
export type { AccountCode, AccountType, CatalogueAccount } from './domain/account-catalogue.js';
export {
  POSTING_RULE_GATE,
  POSTING_RULE_REGISTRY,
  PostingService,
  type PostingRuleGate,
  type RecordPostingInput,
} from './application/posting.service.js';
export type {
  CashDeliveredInput,
  MerchantCourierDeliveredInput,
} from './domain/posting-rules/cash-rules.js';
export { postingRefused } from './domain/posting-rules/cash-rules.js';
export {
  onlinePostingRefused,
  type OnlineCompletedRuleInput,
} from './domain/posting-rules/online-rules.js';
export { currentVersion, POSTING_RULES, ruleFor } from './domain/posting-rules/registry.js';
export { onlineCompletionRules } from './domain/posting-rules/readiness.js';
export { additionRuleKey, compensationRuleKey } from './domain/posting-rules/accrual-rules.js';
export {
  LedgerSettlementReader,
  type OwnerAmount,
  type PostingSummary,
  type SettlementScope,
  type UnclaimedEntry,
} from './application/ledger-settlement-reader.js';
export { csvRow, formatMinor, moneyCells } from './domain/report-format.js';
export { ledgerKindName } from './domain/report-words.js';
export { validateReportRange } from './domain/ledger-report-params.js';
export {
  type ReportScope,
  resolveReportScope,
  type ResolvedScope,
} from './application/report-scope.js';
export { AdjustmentService } from './application/adjustment.service.js';
export { CourierDirectory, type CourierDirectoryPort } from './application/party-directory.js';
export { LedgerParties, type MarketAccount } from './application/ledger-parties.js';
export { PartyNames, type NamedPartyType } from './application/party-names.js';
export { lockOfficeCash, lockPartyBooks } from './application/cash-drawer.js';
export { DebtRepayments, type DebtRepaymentsPort } from './application/debt-repayments.js';
