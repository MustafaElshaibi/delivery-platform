# ADR-0034: Code catalogue and read-only accounting reports

- **Status:** Development design; accounting review pending (D-012/D-013)
- **Date:** 2026-12-10

The ledger engine already stores account code, owner, market, currency and normal side. Define stable names, owner, type and side in a code catalogue. Existing cash codes retain their meanings. No schema migration is required: classification is presentation metadata, while existing immutable rows and normal sides remain authoritative. Unknown historic codes can still be displayed by their stored code and side.

Trial balance groups entries by account with an inclusive posting-time cutoff and reports debit, credit and signed normal balance. Totals must match. General ledger CSV reads entries in bounded pages, with an inclusive start and exclusive end, escapes spreadsheet formulas and formats BIGINT amounts using the currency exponent. Both reports are scoped to one market and currency. Finance and Super Admin receive `accounting.read`; exports append an actor, market, currency and range to the audit log. The [review package](../accounting-review-package.md) distinguishes actual postings from proposals and keeps the principal-or-agent question open.

## Addendum (T-SETTLEMENT-001): ledger reports

Read-only statements, custody, receivables, payables and suspense reports are served by `LedgerReportsService` under `/admin/accounting/ledger-reports` (see api-contracts.md). They share the `accounting.read` permission, audit every CSV export, and never write to ledger tables. Their `from`, `to` and `asOf` are inclusive so that a closing balance equals the trial balance at the same instant (the general-ledger CSV keeps its exclusive end). The shared CSV helper no longer prefixes a plain negative numeral (for example `-123.45`) with a quote, so signed amounts stay numeric in spreadsheets; every other cell starting with `=`, `+`, `-`, `@`, tab or carriage return is still prefixed. Merchant custody has no chart account, so the custody report covers courier cash in hand only.
