# Finance UI design (R10: T-WEB-008, T-WEB-005, T-SETTLEMENT-005 admin side)

Status: **stage 1, design for approval.** No UI code exists yet. Sources: [settlement-lifecycle.md](settlement-lifecycle.md) §4, §5, §8, §10; [api-contracts.md](api-contracts.md) (settlements, payouts, adjustments, accounting reports); `packages/api-spec/openapi.json`; D-036 to D-054. The courier app is out of scope.

## 1. Principles

- **The API is the authority.** The UI hides what the profile lacks (`hasPermission`) and disables what four eyes forbids, but every refusal (403 `FOUR_EYES_REQUIRED`, `RECENT_AUTH_REQUIRED`, 409 conflicts) is still handled and shown in the person's language. Hiding is UX only.
- **Same architecture as existing pages:** TanStack Start routes under `apps/admin-web/src/routes/_authed/`, one `*.functions.ts` BFF module per area (`createServerFn` + `withApi`, results `{ok, value | error}`), React Query for reads, `useDescribeError` for messages, `askStepUp(result)` on `RECENT_AUTH_REQUIRED` (the person confirms in the existing `StepUpDialog` and repeats the action).
- **Read-mostly, explicit writes.** Every write is a button that opens a small confirm form. Nothing posts or sends money from this UI (manual model, R6): the UI records what people did.

## 2. Admin navigation and pages

One nav link, **Finance** / **المالية**, shown when the profile has `settlements.read`, `accounting.read` or `payments.read` (the last only since T-WEB-016). It opens a layout route `_authed/finance.tsx` with tab links, each tab filtered by its own permission. The existing `/accounting` and `/ledger-reports` links stay where they are (one stays in the top nav; the Finance layout also links to them).

| Route | Tab | Shown with | Reads | Writes (permission) |
|---|---|---|---|---|
| `/finance/statements` | Statements | `settlements.read` | `GET statements` (filters market, stream, status, partyId, runId; cursor), `GET runs` | Manual run (`settlements.prepare`) |
| `/finance/statements/$statementId` | detail | `settlements.read` | `GET statements/:id`, `…/lines` (afterLine), `…/lines.csv`, `GET payouts?…`, `GET collections?statementId` | submit, void (`settlements.prepare`); approve, return (`settlements.approve`); prepare payout (`payouts.propose`); record collection (`payouts.execute`) |
| `/finance/payouts` | Payouts | `settlements.read` | `GET payouts` (market, partyId, status) | none on the list |
| `/finance/payouts/$payoutId` | detail | `settlements.read` | `GET payouts/:id` (allocations, cases) | approve, reject, cancel, mark-sent, confirm, report-failed, report-unknown, execute, fee, cancel-unsent, recheck, not-found propose/approve, return propose/approve, return-evidence (each with its permission, section 4) |
| `/finance/destinations` | Destinations | `settlements.read` | `GET destinations` | propose, verify, reject, retire (`payout_destinations.manage`) |
| `/finance/collections` | Collections | `settlements.read` | `GET collections` | record, confirm, reject (`payouts.execute`) |
| `/finance/adjustments` | Adjustments | `accounting.read` | `GET ledger/adjustments`, `…/:id` | propose (`ledger.adjustments.propose`), approve, reject (`ledger.adjustments.approve`) |
| `/finance/cases` | Payout cases | `settlements.read` | `GET payouts?status=UNKNOWN` and `PROCESSING` (cases come embedded in the payout view) | `recheck`, not-found and return actions (`payouts.reconcile`), through the payout detail |
| `/accounting` (exists) | Accounting reports | `accounting.read` | `trial-balance`, `general-ledger.csv` | none |
| `/accounting/posting-rules` (new) | Posting rules | `accounting.read` | `GET posting-rules` | none |

A page whose permission is missing redirects to `/` in `beforeLoad` like the other pages. A tab is not shown at all. A signed-in user with `settlements.read` but not `payouts.propose` sees the payout list and details with no action buttons.

### 2.1 Page contents

**Statements list.** Market picker (required: money is never summed across markets; the pattern of `cash-reconciliation`), stream (merchant earnings / courier earnings), status filter, party filter (a list, T-WEB-019). Columns: party, period (start is "first statement" when null), status badge, net (signed, with "platform owes party" / "party owes platform" wording, never a bare minus), payable, receivable, paid, collected, outstanding. Row links to the detail. A "Build statements" button (manual run: market, stream, cutoff date-time not in the future) shows the run result and skipped parties ("party already has an open draft"). Runs panel below the list (status, statement count, skipped).

**Statement detail.** Header: party, market, stream, status, version, `contentHash` (short, copyable). Amounts block (brought forward, period net, net, payable, receivable, reserved, paid, collected). Lines table (line number, type including "brought forward", time, kind, account, side, amount, effect; "posted before this period" badge for `postedBeforePeriod`), paged by `afterLine`, with a "Download CSV" link (audited server-side). Timeline: submitted by/at, approved by, returned reason, voided reason, carried to. Action panel by status:

- `DRAFT`: **Submit for approval**, **Void** (reason).
- `PENDING_APPROVAL`: **Approve**, **Return** (reason). If the viewer is the submitter, both are disabled with the four-eyes notice.
- `APPROVED`, `PARTIALLY_PAID`, `PAYOUT_FAILED` with payable remaining: **Prepare payout**. With receivable remaining: **Record collection**.
- Other statuses: read-only.

Payouts and collections touching this statement are listed under the amounts.

**Prepare payout dialog** (`payouts.propose`): party and market come from the statement; method (`BANK_TRANSFER`, `CASH`, `PROVIDER` only when the API answers; a `PAYOUT_METHOD_NOT_ENABLED` refusal is explained); destination chosen from that party's `VERIFIED` destinations of the method (masked); amount typed in major units, converted with `toMinor`, default and maximum = outstanding payable; a smaller amount is a **partial payout** (the statement becomes `PARTIALLY_PAID` after confirmation, the remainder stays outstanding or is carried). The request uses `amountMinor` (oldest statements first), and the created payout's allocations are shown afterwards. Cash: the `PAYOUT_CASH_INCREMENT` refusal shows the market increment. Retry after a failure sets `retryOfPayoutId`.

**Payout detail.** Status badge, amount, method, masked destination and version, allocations (statement, amount, link), actors (prepared, approved, executed, confirmed), references (external reference, evidence reference, provider key and reference), fee, return fields, expiry (a countdown for `PREPARED`), `approvalHash` (short). An **action panel** shows only the actions valid for the status (state machine in settlement-lifecycle §5.1) and, per action, a reason or reference field:

| Status | Actions (permission) |
|---|---|
| `PREPARED` | Approve (`payouts.approve`; not preparer), Reject with reason (same), Cancel with reason (`payouts.propose`) |
| `APPROVED` | Manual method: **Record sent** with bank reference (`payouts.execute`; do this *before* moving money). Provider method: **Execute** (`payouts.execute`). Cancel with reason (`payouts.propose` plus `payouts.approve`) |
| `PROCESSING` | Manual: Confirm with evidence reference (not the sender), Report failed with evidence and failure code (not the sender), Report unknown (`payouts.execute`). Provider: Recheck (`payouts.reconcile`); Cancel-unsent when the call never started (`payouts.approve`, not the sender) |
| `UNKNOWN` | Everything above that resolves it with evidence, plus the "not found" proposal and approval (`payouts.reconcile`, sections 4 and 6) |
| `SUCCEEDED` | Record fee, once, not for cash, not by the sender (`payouts.execute`); Propose bank return with evidence (`payouts.reconcile`; not for cash) |
| `FAILED`, `CANCELLED`, `REJECTED`, `EXPIRED`, `RETURNED` | Read-only; **Prepare retry** link on `FAILED`/`CANCELLED` |

**Payout cases** (the tab is named so, apart from Payment cases). Lists payouts with an open case: `UNKNOWN`, stale `PROCESSING`, and any payout whose `cases[]` has an unresolved `AMOUNT_MISMATCH` or `CONTRADICTORY_EVIDENCE`. Columns: payout, case kind, checks, next check, escalated badge (`escalatedAt`), age. Escalated cases are sorted first. `AMOUNT_MISMATCH` and `CONTRADICTORY_EVIDENCE` show their observed amount and a read-only note "nothing is posted until Finance resolves it; no resolution route exists yet" (R7 open item). The page links to the payout detail where the actions are.

**Destinations.** List by market and party. Columns: party, method, version, status, masked details, proposed by, verified by, close reason. Actions: **Propose** (`partyType`, `partyId`, `marketId`, `method`, details form: name, bank name, account number, IBAN, phone; sent once, never shown again), **Verify** (not the proposer), **Reject** and **Retire** (reason). One verified destination per (party, market, method) is enforced by the API; the UI explains `PAYOUT_DESTINATION_*` refusals.

**Collections.** List by status and statement. Record (`statementId`, `amountMinor` ≤ receivable remaining, channel, external reference), Confirm (not the recorder), Reject (reason). Also reachable from the statement detail.

**Adjustments.** List (status, market, party; cursor). Detail shows kind, reason, party, amount, `reversesTransactionId`, evidence, proposer, deciders, `expiresAt` with countdown, and a hint "approved adjustments are claimed by the party's next statement". **Propose** form: kind (template or `REVERSAL`), market, party id, amount, reason (required), optional evidence upload; `REVERSAL` asks for the transaction id instead of party and amount. Gated kinds (`COURIER_PAY_REDUCTION`, `MERCHANT_RECEIVABLE_WRITE_OFF`) are not offered. Approve (version and hash) and Reject (reason) for another person.

**Accounting reports (admin side of T-SETTLEMENT-005).** Ledger reports (account statement, merchant and courier statements, balances, suspense, CSVs) already exist in `/ledger-reports`. R10 changes: (1) the trial balance on `/accounting` formats money with the currency exponent instead of raw minor units and offers the market from a picker instead of a pasted id; (2) new `/accounting/posting-rules` page lists the rules (key, version, current, kind, accounts, review status shown as "Development, not accounting-approved" until `ACCOUNTING_APPROVED`, examples); (3) the statement detail links to the party's ledger report for the same period so a person can reconcile statement net to ledger. No page claims accounting approval.

## 3. Four eyes in the UI

Rule: where a pair of roles must be two different people, the page knows the first person's user id from the row (`submittedBy`, `preparedBy`, `executedBy`, `recordedBy`, `proposedBy`, `proposedBy` on cases) and compares it with `profile.id`, as `cash-review.tsx` does.

| Pair | Row field |
|---|---|
| statement submit / approve, return | `submittedBy` |
| payout prepare / approve, reject | `preparedBy` |
| manual execute / confirm, report failed | `executedBy` |
| fee | `executedBy` (the sender) |
| not found propose / approve | the case's `proposedBy` and `executedBy` |
| bank return propose / approve | the return proposer |
| collection record / confirm | `recordedBy` |
| destination propose / verify | `proposedBy` |
| adjustment propose / approve, reject | `proposedBy` |

When the viewer is the first person, the second action's button is **disabled** and a visible note replaces it: "You prepared this payout. A different person must approve it." (ar: «أنت من أعدّ هذا الصرف. يجب أن يعتمده شخص آخر.»). When the viewer is not the first person, the row says who is waiting: "Waiting for approval by another person" with the preparer shown as "you" or as the actor id (see gap G2). The note is a UI aid only. A 403 `FOUR_EYES_REQUIRED` from the server (for example the same person acting from two sessions, or the sender rule for fee) shows the same note. Cancel of an approved payout needs both `payouts.propose` and `payouts.approve`; a missing second permission shows `PAYOUT_CANCEL_NEEDS_APPROVER` text.

## 4. Step-up and idempotency

- **Step-up applies to every write** listed above (ADR-0027). A write that returns `RECENT_AUTH_REQUIRED` calls `askStepUp(result)`; the confirm form keeps its inputs and the person presses the button again. Reads never need it.
- **Idempotency-Key** is required by payouts, destinations, collections and adjustments writes. Each confirm form creates `crypto.randomUUID()` in `useState` when it opens (pattern of `orders.$orderId.tsx`), reuses it for retries after step-up or a network failure, and a new form gets a new key. The server function passes it as the `Idempotency-Key` header. Statement and run actions take **no** key; they send `expectedVersion` and `expectedHash` from the loaded row, which makes a repeat harmless.
- **Stale data.** `SETTLEMENT_VERSION_CONFLICT`, `SETTLEMENT_HASH_MISMATCH`, `PAYOUT_VERSION_CONFLICT`, `PAYOUT_HASH_MISMATCH`, `ADJUSTMENT_VERSION_CONFLICT`, `ADJUSTMENT_HASH_MISMATCH` refetch the row and show "This record changed; check it and try again." `PAYOUT_MATERIAL_CHANGE` explains the payout was cancelled and the reservation released.

## 5. Money, dates and masking

- **Money is never a float.** Amounts are decimal minor-unit strings plus a currency code. Display uses the existing `formatMinor(minor, exponent)` (string arithmetic, grouping) and input uses `toMinor(input, exponent)` (rejects extra fraction digits, Arabic digits accepted). The currency code is shown with every amount; amounts in different currencies are never added; page totals come from the API, never summed in the browser. Amounts render inside `<bdi dir="ltr">` so they stay readable in RTL. Signed statement positions use words ("Platform owes the party" / "Party owes the platform") with the absolute amount; a bare minus is used only in line tables where the API gives a signed effect.
- **Exponent.** Statements carry `exponent`. Payouts, collections, adjustments and destinations do not (G3). Until the API adds it, stage 2 uses a small `currencyExponent` helper keyed on currency (D-003a: 0, 2 or 3 digits) that fails visibly (shows the raw minor units with the currency) for an unknown code.
- **Destination details.** The UI only ever shows `maskedDetails` / `maskedDestination` (last 4, from the API). The propose form is write-only: after submit the inputs are cleared and not kept in React Query cache, URL, localStorage or logs. The BFF function logs no body. Account number and IBAN fields use `autocomplete="off"`. Return evidence opens through `GET return-evidence` (a 5-minute audited link) in a new tab, never stored.
- **Dates** use the existing locale formatters; amounts and ids are `dir="ltr"`.

## 6. Reconciliation (UNKNOWN) UX

The UNKNOWN payout detail shows an explanatory banner: "The outcome is not known. The amount stays reserved; do not pay again." with the facts that matter: time since the call or "sent" record, checks done, next check, escalation, provider reference. Actions:

- Manual payout: **Confirm** (bank statement line as evidence) or **Report failed** (bank rejection or absence of the statement line), both by someone other than the sender. Nothing times out to FAILED.
- Provider payout: **Recheck** only schedules the worker. **Not found** is a two-step flow: *Propose* is enabled only when the API's 422 `PAYOUT_TOO_YOUNG` / `PAYOUT_NOT_ENOUGH_NOT_FOUND_CHECKS` do not apply (the UI shows the refusal text with the remaining requirement rather than guessing the policy), a different person *approves*, and the payout becomes FAILED with the reservation released.
- A late success stays possible and is shown when it arrives; the UI never says "failed" for UNKNOWN.

## 7. States: loading, empty, error

Every list: a loading line, an empty state with a sentence that says why ("No statements yet for this market. Statements are built by the schedule or by a manual run."), an error `Alert` using `describeError` for the stable code (including `PAYOUTS_DISABLED`: "Payouts are switched off in this environment"), a retry button, and cursor "Load more". A market must be chosen before data loads. Detail pages: 404 codes (`SETTLEMENT_STATEMENT_NOT_FOUND`, payout and adjustment not found) show a not-found card with a back link. Forms show field errors from validators first, then the API code. Buttons are disabled while a mutation is pending, so a double click cannot send two requests (idempotency covers the rest).

## 8. Texts (ar / en)

Admin console texts live in `apps/admin-web/src/i18n/messages.en.ts` and `messages.ar.ts`; the unit test requires identical key paths and value kinds. New texts go under one new group `finance` (nav, tabs, labels, status names for statement, payout, destination, collection, adjustment and case, action names, four-eyes notes, empty states, form labels, banners) plus an `errors` extension for the new stable codes (list in api-contracts: payout, collection, adjustment, settlement codes). No inline ternary Arabic like `/accounting` uses today for new strings; the existing accounting page strings move into the catalogue when the page is touched. Statuses and codes are shown as translated words, never the raw enum. Arabic uses Western digits through the existing `digits` helper convention (inputs accept Arabic-Indic digits). Words fixed in advance: payout = «صرف» (to the party) or «دفعة», statement = «كشف التسوية», four eyes = «اعتماد شخصين», destination = «وجهة الصرف».

Merchant web has its own catalogue (`apps/merchant-web/src/i18n`); the statements view adds a `settlements` group in both languages with the same test.

## 9. Merchant web: read-only statements (T-WEB-005)

- Route `/settlements/$merchantId` (list) and `/settlements/$merchantId/$statementId` (detail), linked from the merchant card on the home page **only for memberships with role OWNER** (the home page already knows `m.role`, as it does for documents). A MANAGER or STAFF never sees the link; the direct URL shows the API's 403 text.
- Reads: `GET /merchant/merchants/:merchantId/settlements` (cursor) and `…/:statementId` (`statement`, `lines`, `payouts`, `nextAfterLine`). The API only returns statements that can no longer change; the empty state says "Statements appear here after the platform approves them."
- List columns: period, status, payable, receivable, paid, collected. Detail: amount block with the sign wording "The platform owes you / You owe the platform", the lines table (order reference where `orderId` is set, kind, amount), and "Payments sent": status, method, amount for this statement, **masked destination only**, sent and outcome times. An `UNKNOWN` payout reads "Being confirmed" (not "failed", not "paid"). A `RETURNED` payout reads "Returned by the bank; it is due again on the next statement".
- No actions, no CSV, no staff names or ids (no `submittedBy` etc. reach the merchant DTO).
- Money formatting reuses `apps/merchant-web/src/lib/money.ts`. Playwright: an owner sees a seeded approved statement with a partial payout; a manager has no link.

## 10. Playwright journeys (real API, serial, admin suite first)

Admin helpers needed: seed two Finance staff (the console already creates staff; reuse `withDb` for statements), TOTP sign-in helpers per user, a seeded approved statement via direct DB inserts or the existing seeding path (run + build through API if a ledger fixture is available; otherwise insert ledger postings with the integration spec's SQL).

1. **Four eyes with two users (statement).** User A signs in, opens a seeded `DRAFT` statement, submits (step-up prompt appears; confirms with TOTP; repeats). The same page for A shows **Approve disabled** with "A different person must approve". User B signs in in a second browser context, sees the pending statement, approves. Status becomes `APPROVED`; A's page, reloaded, shows it.
2. **Partial payout.** Verified destination exists (propose by A, verify by B first, also a four-eyes check). A prepares a payout for 40% of the payable (typed in major units); statement shows "reserved". B approves. A records sent with a bank reference, B confirms with evidence. Statement becomes `PARTIALLY_PAID`, paid = 40%, outstanding = 60%; the merchant-web owner sees the statement with the partial payment and a masked destination.
3. **UNKNOWN payout case.** A manual payout in `PROCESSING` is reported unknown by the executor. The Payout cases page lists it; the banner says "do not pay again"; the statement shows `PAYOUT_UNKNOWN` and no new payout can be prepared for the reserved amount (`PAYOUT_OUTCOME_UNKNOWN`/`PAYOUT_OVER_ALLOCATED` text). The other user confirms with evidence; the status becomes `SUCCEEDED`. A second pass for a provider payout (fake sandbox, needs `PAYOUT_PROVIDER=fake-sandbox` in the E2E API env) covers recheck and "not found" propose refused with `PAYOUT_TOO_YOUNG`; if the E2E env cannot enable the fake, that part runs as a Vitest component test instead and is reported as such.
4. **Adjustment propose and approve.** A proposes `MERCHANT_GOODWILL_CREDIT` with a reason; the list shows it `PROPOSED`, Approve disabled for A; B approves; status `APPROVED`; the amount appears as an unclaimed ledger entry in the next built statement (checked through the party's ledger statement page or the next statement's lines).
5. **Arabic / RTL.** One pass of the statements and payouts pages with the `dp_lang=ar` cookie: `dir=rtl`, Arabic headings, amounts still `dir=ltr`.
6. **Permissions.** A SUPPORT user has no Finance link; direct URL redirects home.
7. **Merchant web.** OWNER sees statements; MANAGER has no link (journey 2's tail).

Vitest (admin): `formatMinor`/`toMinor` for exponents 0, 2, 3 and 16-digit limits; a four-eyes helper (`canSecondStep(viewerId, firstId)`); the status-to-actions table (pure function used by the payout panel, one case per status); idempotency-key reuse across a step-up retry; i18n parity (existing test). Merchant: statement view formatting and masked destination.

## 11. Implementation order (stage 2)

1. `finance.functions.ts` BFF modules (statements, payouts, destinations, collections, adjustments), shared `call` helper extracted from `payouts.functions.ts` (small refactor), lib helpers (four-eyes, actions table, currency exponent).
2. Statements pages, then payouts (largest), destinations, collections, adjustments, cases, accounting posting rules and trial balance formatting.
3. Merchant web statements.
4. i18n (both catalogues in the same commit as each page), Vitest, Playwright journeys.
5. `TASKS.md` rows, `docs/api-contracts.md` and `docs/authorization.md` only if an API route is added.

## 12. API gaps and decisions needed

| # | Gap | Impact | Proposal |
|---|---|---|---|
| G1 | **Party names.** Statements, payouts, destinations and adjustments carry `partyId` only. Merchant and courier lists need `merchants.manage` / `deliveries.manage`, which Finance does not have. | A table of uuids is unusable for Finance. | Additive read fields `partyName` on `StatementDto`, `PayoutDto`, `DestinationDto`, `AdjustmentDto` (settlement/ledger services already hold `MerchantQueries` and `CourierDirectory`), or a `GET /admin/settlements/parties?marketId&q`. Needs your decision. Fallback: show the id with a copy button and filter by pasted id. |
| G2 | **Actor names.** `preparedBy`, `approvedBy` etc. are user ids; the staff list needs `roles.platform.manage`. | The UI can say "you" or "another person", not who. | Accept for MVP (the identity is still audited); optional later `actorName`. |
| G3 | **Exponent** is only on statements. | Formatting payouts, collections, adjustments needs a currency table. | Additive `exponent` on `PayoutDto`, `CollectionDto`, `AdjustmentDto`, or accept the helper in section 5. |
| G4 | **No case list route.** Cases are inside `PayoutDto.cases`; cannot filter "open or escalated". | The Cases page loads UNKNOWN and PROCESSING payouts and filters client side. | Fine for pilot volumes; a `hasOpenCase` / `escalated` filter on `GET payouts` only if lists grow. |
| G5 | **No resolution route** for `AMOUNT_MISMATCH` and `CONTRADICTORY_EVIDENCE` cases (R7 open). | The UI can show them, not resolve them. | Read-only in R10; resolution is a separate backend slice (decision needed on posting for partial confirmations, D-050). |
| G6 | **Enabled payout methods** and `settlement.payouts` policy are not readable by `settlements.read` alone (policy view needs `policies.read`). | Method choice list may offer a method the market refuses. | Offer all three, explain the stable refusal code; or read the policy view when the profile has `policies.read`. |
| G7 | **Evidence upload** purposes: `PAYOUT_EVIDENCE` and `LEDGER_ADJUSTMENT_EVIDENCE` exist in the API, but the console's `files.functions.ts` only wraps two other purposes. | Return-propose and adjustment evidence file attach needs a BFF upload wrapper. | Add the wrapper in stage 2 (no API change); until then the text reference fields (`evidenceReference`) are the main evidence path and file attach is optional. |
| G8 | **No collections filter by market or party**; `GET collections` takes `statementId` and `status`. | The Collections tab lists recent items and a statement id filter. | Acceptable; per-statement view is the main path. |
| G9 | Schedules and settlement policies have no dashboard page (api-contracts). | Out of scope for R10; the existing generic Policies page edits them if its texts cover the keys. | Check in stage 2; not part of this slice. |

Questions for you: G1 (API change or fallback), G3 (API field or helper), and whether the Cases tab should be a separate top-level tab (as above) or only a filter on Payouts.

## As built: repairs and recorded follow-ups (R10 review)

- **Currency digits** come from the platform's data (each market's policy view, loaded once in the Finance layout), never from a table in the UI. Typed amounts go through `amountToMinor`, which refuses an unknown exponent, zero and too many decimals. Display falls back to raw minor units with "(minor units)".
- Merchant statement lines page with "Load more" and "Showing N of M" (`lineCount`); the admin lines table already did.
- Four-eyes blocking applies only to actions whose spec names a `firstActor`; the payout approval of a "not found" or a return is blocked only for the proposer of the open case of that kind.

## As built: party names and the statement filter (R11)

- Admin read DTOs `StatementDto`, `PayoutDto`, `DestinationDto` and `AdjustmentDto` carry an additive `partyName: string | null` (G1 resolved). Names come from `MerchantQueries.merchantNames` and `AccountDirectory.displayNames` through the ledger's `PartyNames` service: one lookup per party type per page; an unknown party is `null`; nothing but the name is returned. Merchant and courier statement views are unchanged. Collections and cases carry no party, so they have no name.
- The UI shows the name with the short id and a copy button (`PartyRef`); with no name it shows the id alone.
- `GET /admin/settlements/payouts` takes an optional `statementId` (uuid): only payouts with an allocation to that statement (the allocation table is already indexed by statement id; no migration). The statement page asks for its payouts with it and follows pages until done. Follow-up m2 is closed.

## As built: overview and reports (T-SETTLEMENT-005)

- `/finance` now opens on **Overview** (section 2 listed Statements first). The Overview and Reports tabs are shown to anyone who reaches Finance; each card and section follows its own permission (`accounting.read` for ledger figures, `settlements.read` for payouts).
- **Overview** (`/finance/overview?marketId=`): cards for cash and clearing, owed by the platform, owed to the platform (courier cash in hand is the cash exposure), suspense and unapplied receipts, plus "other" only if an account fits none; payouts in flight; the month-to-date result. No figure is added up in the browser. Markets have no time zone, so days and the month are UTC and the page says so.
- Every amount links to what explains it: a platform account to its statement in `/ledger-reports`, a party-owned code to the balances by owner as of that day, the result to Reports, in-flight counts to the filtered lists (the collections and cases lists have no market filter).
- **Reports** (`/finance/reports?marketId&from&to`): income summary (kinds expandable), account movements, the payout report with its ledger check, CSV links through `/api/finance-reports/csv`, and a standing note that the posting rules are development rules not reviewed by an accountant. A failed balance or ledger check shows a warning.
- A returned payout does not reopen its statement: it shows as payable in the ledger at once and in "approved statements still to pay" only from the next statement.
- `/ledger-reports` takes validated URL parameters (`report`, `marketId`, `from`, `to`, `code`, `ownerType`, `ownerId`, `partyId`) and runs the report once when opened with them; it gained an owner-type filter for the balance reports.
- `/ledger-reports` says what happened: loading, an empty report, a refusal or failure with "try again" (as `ReportState` does on the finance pages), a missing identifier, and a failed CSV download (the CSV route answers the API's error code; the page fetches the file and saves it). The finance overview and reports CSV links fail the same way.


## As built: refunds and payment cases (T-WEB-016)

One read was added (`GET /admin/orders/:orderId/refunds`); no schema, posting or permission change. Code: `lib/refunds.ts` (rules, unit tested), `server/refunds.functions.ts` (one server function per route), `components/refunds.tsx` and `order-refunds.tsx`.

| Route | Shown with | Writes (permission) |
|---|---|---|
| Order page, **Refunds** card: every refund of the order with its state, proposals, open cases, the amount that can still be refunded | `payments.read` | propose online or cash refund (`refunds.propose`) |
| `/finance/refunds?marketId&orderId&requestStatus&cashStatus` | `payments.read` | approve, reject (`refunds.approve`, not the proposer); cancel (`refunds.propose`: the proposer, or an approver); retry of a failed cash refund (`refunds.propose`); record, confirm, reject a payout and open its proof (`refunds.disburse`; confirm and reject not the recorder) |
| `/finance/payment-cases?marketId&status&kind`, `…/$caseId` | `payments.read` | ask the provider now, propose “not found”, approve or reject it (`payments.reconcile`, decisions not the proposer); retry of a failed online refund (`refunds.propose`) |

- Staff who only follow payments (Operations, Support) open Finance on Refunds; Overview and Reports stay with `settlements.read` or `accounting.read`.
- The order card offers a proposal only while the API's `refundableMinor` is above zero, by the route `refundableMethod` names; the screen computes no amount. The retry of a failed refund is offered where it was before (Refunds page, payment case).
- A refund reads "Refunded" only for `SUCCEEDED`; `PROCESSING` and `UNKNOWN` read "Being confirmed". No control marks a payment or refund as successful.
- Writes (except the recheck, whose route takes none) send an Idempotency-Key kept per identical request until it succeeds; decisions send the expected version.
- Approving a completed order's refund shows the five allocation parts only when the API asks (or the box is ticked); none is pre-filled (D-032).
- Journeys: `tests/e2e/refunds.spec.ts`, seeded through the API (`refunds-seed.ts`), except the attempt with an unknown outcome, which the fake provider cannot produce and is written to the test database.

What the screens cannot show without a new read field (the API still enforces each):

- why a cash order has nothing to propose (no overpayment, not handed in, not yet in the books, or already refunded): the card says so in one sentence;
- the market filter of the proposals list.

The refunds and payment-case lists load 200 at a time with "load more" (`meta.nextCursor`). Cases can be ordered "newest first" (default) or "unresolved, oldest first" (`?sort=queue`).

## As built: office cash (T-SETTLEMENT-008)

`/finance/office-cash` (in the books group, `accounting.read`), Arabic and English. One market at a
time: balances; the company transfer limit with its parts; shortages waiting for a review, money
held for an owner and courier shortages still missing cash, each with the action that completes it;
the records with type and status filters. The new-record form shows only the fields of the chosen
type; a type the market has not enabled cannot be chosen. A pending record shows Confirm and Reject
to a second person only (a bank deposit has Confirm only, with the bank's figures and evidence);
a confirmed record shows Reverse. Buttons hide by permission; the API checks every one again.

