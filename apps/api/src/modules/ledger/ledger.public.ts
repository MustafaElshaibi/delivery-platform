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
