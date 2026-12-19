# Session 53: courier app earnings statements (T-SETTLEMENT-004)

UI only, no API change. Uses `GET /courier/earnings/statements` and `/{statementId}` through the regenerated Dart client (`pnpm mobile:generate`; generated code is not committed).

## Built (`apps/courier-mobile`)
- Earnings screen gets a "Statements" row (`open-statements`) -> `/earnings/statements` (list, cursor paging) -> `/earnings/statements/:id` (detail).
- `features/earnings/statements/`: `statement_logic.dart` (money, position, still payable, payout wording; pure), `statement_repository.dart`, `statements_screen.dart`, `statement_detail_screen.dart`. Texts in `core/l10n/statement_strings.dart` (ar default, en).
- Money: `formatMoney` with the statement's `exponent`; an exponent that is not an integer 0..18 shows raw minor units labelled "minor units" (never guessed digits). No currency table.
- UNKNOWN payout -> "Being confirmed". Only the masked destination is shown; nothing is logged.
- Error codes go through `failureMessage`; `SETTLEMENT_STATEMENT_NOT_FOUND` has its own text.

## Verification
- `flutter analyze` (courier): no issues. `flutter test` (courier): 76/76, of which 13 new (`test/statements_test.dart`: 0/2/3 digits, unknown exponent, position, still due, wording, list, paging, RTL/LTR, empty, error+retry, detail, line paging, not found).
- Debug APK: NOT built. Gradle fails on this machine with `java.io.IOException: Unable to establish loopback connection` (JVM selector pipe; also fails with the sandbox off, after `--stop`, and with `preferIPv4Stack`). A .NET loopback listener works, so it is a JVM/Windows networking issue to fix or rerun elsewhere. Dart compiles (analyze + tests).
- Not touched: shared Dart packages, API, TS apps (so `pnpm lint/format/typecheck` were not run).

## Review repairs (Opus)
Carried-forward statements show "Carried to a later statement" instead of an amount still due (courier app and merchant-web detail); every ledger line kind has an ar/en label with a sign-based neutral fallback; a generation counter drops stale pages after a refresh; period reads "from … to …" in words; PROCESSING is "In progress" and failures say the team will follow up; D-038 comment on the courier-owes case. Counts: courier `flutter analyze` clean, `flutter test` 81/81; merchant-web Vitest 31/31; `pnpm lint`, `format:check`, `typecheck` clean. APK not built (Gradle loopback error).
