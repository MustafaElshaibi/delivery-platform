# ADR-0034: Code catalogue and read-only accounting reports

- **Status:** Development design; accounting review pending (D-012/D-013)
- **Date:** 2026-12-10

The ledger engine already stores account code, owner, market, currency and normal side. Define stable names, owner, type and side in a code catalogue. Existing cash codes retain their meanings. No schema migration is required: classification is presentation metadata, while existing immutable rows and normal sides remain authoritative. Unknown historic codes can still be displayed by their stored code and side.

Trial balance groups entries by account with an inclusive posting-time cutoff and reports debit, credit and signed normal balance. Totals must match. General ledger CSV reads entries in bounded pages, with an inclusive start and exclusive end, escapes spreadsheet formulas and formats BIGINT amounts using the currency exponent. Both reports are scoped to one market and currency. Finance and Super Admin receive `accounting.read`; exports append an actor, market, currency and range to the audit log. The [review package](../accounting-review-package.md) distinguishes actual postings from proposals and keeps the principal-or-agent question open.
