# ADR-0038: Posting-rule registry, settlement statements and payouts

- **Status:** Proposed design (2026-12-11). Implementation follows the slices in [`settlement-lifecycle.md`](../settlement-lifecycle.md#10-implementation-slices). **The design has no accounting approval** (D-012/D-013). Real-money postings and payouts stay disabled in production until a qualified accountant and the owner approve them.
- **Implements:** D-003/D-003a (money), D-004 (market segregation), D-005 (settlement and payout states), D-011 (commission, fees, discounts, courier earnings, schedules), D-012 (custody, offsets, discrepancies), D-013 (ledger), D-017b (four eyes), DC-001/DC-004 (configuration), and the owner's brief for T-SETTLEMENT-002, T-SETTLEMENT-004 and T-REQ-005.
- **Builds on:** [ADR-0005](0005-outbox-and-jobs.md)/[ADR-0008](0008-outbox-delivery-guarantees.md) (outbox), [ADR-0009](0009-ledger.md) (ledger engine), [ADR-0012](0012-policy-configuration.md) (policies, with the T-CONFIG-004 effective dates), [ADR-0016](0016-courier-pay.md) (courier pay), [ADR-0017](0017-cash-reconciliation.md) (cash close), [ADR-0027](0027-step-up-authentication.md) (step-up), [ADR-0031](0031-payment-provider-port.md) (provider port pattern), [ADR-0034](0034-accounting-chart-and-reports.md) (chart and reports), [ADR-0036](0036-payment-aggregate-and-lifecycle.md) (online postings P1–P12, reused unchanged).
- **Proposes owner decisions:** D-036 to D-043 in [`open-decisions.md`](../open-decisions.md).

## Context

The ledger engine is in place:

- balanced, immutable, idempotent through `(source_type, source_id, kind)`;
- market-segregated;
- reversals only.

The chart of accounts and the read-only reports exist (ADR-0034, T-SETTLEMENT-001). What is missing:

- **No single home for posting rules.** Three cash builders live in `payments/domain/cash-postings.ts` and the review service. Online rules (P1–P12) are designed but will be built in the payment slices. Courier pay additions and compensation are approved in their modules but post nothing (owner, session 42).
- **No statements and no payouts.** There is no `settlements` or `payouts` table, so nothing decides which payable balance has already been settled.
- **Commercial values are not approved.** The model and its configuration are approved (D-011); the numbers are not.

The owner requires the following:

- rules that administrators cannot author;
- DB-enforced protection against allocating a payable twice;
- four-eyes payouts with step-up;
- no completed payout before authoritative confirmation;
- UNKNOWN outcomes reconciled, never assumed failed;
- production real money disabled until approved.

## Decisions

1. **Posting rules are code, in a registry keyed by event type and version.**
   - A rule is a pure function in `ledger/domain/posting-rules/`. Its inputs are a validated, typed event input (amounts as `bigint`, market, currency, party ids). Its output is lines by account code and owner.
   - Each rule declares:
     - its event type and integer version;
     - the ledger `kind` and `source_type`;
     - the allowed account codes;
     - its input schema;
     - its golden examples;
     - its review status (`DEVELOPMENT` or `ACCOUNTING_APPROVED`, the latter with an approval reference).
   - A new version is a code change. It applies to events whose input snapshot names it (see decision 2). Administrators can neither choose nor edit rule logic. Their only levers are the existing commercial policies and rule tables, which feed rule *inputs*.
   - The registry is validated at startup and in unit tests:
     - every code is in the ADR-0034 catalogue with the declared owner;
     - every golden example balances;
     - property tests prove balance, positive lines and no cross-currency lines for random inputs;
     - each `(event type, version)` pair is unique;
     - an existing `kind` is never given a different source type.
2. **The idempotency key never changes; the version is recorded beside it.**
   - The existing `kind`/`source_type` strings are permanent (for example `cash.delivery_collected`/`payment`), and the version is never part of `kind`.
   - An additive migration gives `ledger_transactions` two nullable columns, `rule_key` and `rule_version`. Historical rows stay `NULL`.
   - A replay happens only when a posting for the key already exists (posting is atomic with the event), so it is rebuilt with that transaction's `rule_version`; a first posting uses the current version. A replay after a deploy therefore produces the same lines instead of `LEDGER_POSTING_CONFLICT`. Business tables need no rule-version column.
   - The existing cash builders become version 1 of their rules, with golden tests proving they emit exactly today's lines.
3. **Posting stays in the business transaction.**
   - `PostingService.record(tx, eventType, sourceId, input)` (ledger public API) validates the input, builds the lines, ensures the accounts and posts.
   - It runs in the caller's transaction, as cash postings do today. No outbox hop, no posting job.
   - Modules call the ledger. The ledger never reads their tables.
4. **The non-online posting matrix** in [`settlement-lifecycle.md` §3](../settlement-lifecycle.md#3-posting-matrix-non-online-events) covers these events:
   - merchant-courier cash;
   - courier pay additions;
   - compensation;
   - cash refunds;
   - settlement normalisation (offset);
   - payouts and payout fees;
   - collections from merchants;
   - authorised adjustments.

   P1–P12 are reused unchanged. One gap is proposed to the payment slices: online completion with a merchant courier.
5. **Manual adjustments are templates, not free journals.**
   - A four-eyes adjustment picks a code-defined template and an amount. Examples: commission correction, merchant goodwill credit, courier pay reduction.
   - It can also be a reversal of a named transaction.
   - Free-form account selection is not offered.
6. **Statements claim ledger entries, one by one.**
   - `settlement_entry_claims (ledger_entry_id PRIMARY KEY)` makes an entry belong to at most one live statement.
   - The time window is only a label. A statement takes every *unclaimed* entry of its party's settlement accounts with `occurred_at ≤ cutoff`.
   - `occurred_at` is the posting transaction's start time. An entry that commits after a statement was built is therefore not lost: the next statement takes it.
   - An exclusion constraint (`btree_gist`) on (party, market, stream, period range) keeps live statement periods from overlapping.
   - Settlement's own postings (normalisation, payouts and collections) are claimed by the statement that caused them, in the same transaction. A bank return's reversal is left unclaimed, so the next statement makes the amount payable again.
7. **There are three separate streams.**
   - **Merchant settlement:** `merchant_payable` and `merchant_receivable`.
   - **Courier earnings:** `courier_payable`. `courier_receivable` joins only if D-038 is approved.
   - **Courier cash remittance:** `courier_cash_in_hand`, handled by the existing T-SETTLEMENT-003 close and never in a statement.

   No statement ever nets cash in hand against earnings.
8. **The statement position is normalised at approval.** The approval transaction (four eyes, step-up) posts `settlement.normalised`, which moves the statement's position into a single account:
   - `merchant_payable` when the net is ≥ 0;
   - `merchant_receivable` when the net is < 0.

   This is the D-012 "offset through approved settlement rules". It is posted at approval, not at draft, because a draft can be voided.
9. **Payout reservations are enforced in the database.**
   - Each statement has counters: `payable_minor`, `reserved_minor` (live payouts: `PREPARED`, `APPROVED`, `PROCESSING`, `UNKNOWN`) and `paid_minor`.
   - A trigger maintains the counters from payout transitions, with `CHECK (reserved_minor + paid_minor <= payable_minor)`.
   - Every payout transition (insert, approve, cancel, expire, execute, outcome) locks the allocated statement rows (id order) before the payout row, because the counter trigger updates statements. A destination change locks only the destination; approval and execution re-check the hash instead of being cancelled synchronously.
   - UNKNOWN keeps its reservation. A retry is a new payout, allowed only after the first is proven `FAILED`.
   - An approval is bound to a hash of statement allocations, amount, currency and destination version. Any difference invalidates it.
10. **Outstanding balances are carried forward explicitly.** When a later statement is built, an approved statement's unreserved remainder becomes a `BROUGHT_FORWARD` line in it, and the old statement becomes `CARRIED_FORWARD`.
    - This applies to a payable remainder and to a negative position alike.
    - It happens only when the old statement has no live payout.
    - A partial unique index lets a statement be carried once.
    - `CARRIED_FORWARD` and `PARTIALLY_PAID` extend the D-005 settlement states. They are proposed in D-036.
    - **Engineering choice under D-036 (R6):** a statement may also go `PAYOUT_PROCESSING → APPROVED`, when its only live payout is rejected, expired or cancelled with nothing paid. The derived status needs it; the design diagram omitted it.
11. **A completed payout is posted only on authoritative confirmation.**
    - Provider payouts are confirmed by the provider's status or a verified webhook.
    - Manual payouts are confirmed by a different person than the one who recorded the transfer, with evidence (D-039).
    - Before that, nothing is posted. UNKNOWN goes to reconciliation. "Not found" needs age, repeated checks and four eyes, as in D-033.
12. **Payout execution follows the payment-attempt pattern.**
    - The `APPROVED → PROCESSING` transaction writes an outbox event. A worker calls the `PayoutProvider` port with `payout:<id>`, then records the outcome in its own transaction.
    - A fake sandbox payout adapter exists for tests. No real adapter is built until a provider is verified.
    - `SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED` (default `false`) blocks execution and manual confirmation in production.
13. **Schedules are policies, not tables.**
    - `settlement.merchant_schedule` and `settlement.courier_schedule` (ADR-0012, MARKET scope, effective-dated) hold:
      - frequency (`DAILY`, `WEEKLY`, `MONTHLY`, `MANUAL`);
      - anchor;
      - local cutoff time;
      - a required IANA `timeZone`, because markets have no time zone;
      - generation delay;
      - minimum payout.
    - Without a policy, a market supports only manual statements. No schedule values are seeded (D-037).
    - Each run is a `settlement_runs` row, `UNIQUE (market, stream, cutoff)`, which records the policy revision it used.
14. **Commercial snapshots stay where they are** (T-REQ-005):
    - commission, fee, discounts and rounding on the order (and its revisions);
    - courier pay at acceptance;
    - additions and compensation at approval;
    - the schedule on the run;
    - the destination and fee bearer on the payout.

    Fixture rows (`fixture = true`) are refused by a production readiness check.
15. **Production gate.**
    - A market's financial activation readiness (T-GEO-011) fails while any rule version used by its enabled methods is `DEVELOPMENT`.
    - It also fails while payouts are disabled in the environment.
    - Changing a rule to `ACCOUNTING_APPROVED` is a reviewed code change that cites the approval. No code claims that approval exists today.

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Posting rules as data (DB-stored templates or a DSL that administrators edit) | The owner forbids administrator-authored posting logic. Data rules would also need their own versioning, validation and review tooling, and a bad edit could post unbalanced or misclassified entries across every order |
| A generic rules engine (JSON logic, decision tables) | The same objection, plus a new dependency. D-011 asks for simple explicit rules, not an engine |
| Leaving builders scattered in each module (status quo) | There is no single place to review, version, test for balance or gate for production. The accounting package would drift from code |
| Rule version inside `kind` | It breaks the permanent idempotency key: a new version would post the same event twice |
| Statements by time window only (ledger balance at the cutoff) | A transaction that started before the cutoff and committed after the snapshot would fall between two statements and be lost |
| Marking ledger entries as settled | Ledger rows are immutable (UPDATE is blocked by trigger, ADR-0009) |
| A `payouts_in_transit` ledger account posted at `PROCESSING` | It posts money movement before confirmation, against the owner's rule, and adds reversals for every failure. DB counters reserve the balance without touching the books |
| Netting courier cash in hand against earnings | The owner requires the streams to stay separate. Cash shortages are never automatic courier debt (D-012) |
| One payout per statement only | It cannot express partial payouts. Paying several statements at once would need per-statement allocations anyway |
| Free-form manual journal entries | A misclassification risk with no reviewable template. Reversal plus templates covers the known needs |
| Settlement in the ledger module | The ledger stays a small engine. Settlement has its own state, jobs and routes, so it gets its own `settlement` module that uses the ledger's public read and post API. Only `settlement_entry_claims` has a foreign key into `ledger_entries` (documented exception: integrity over module purity) |

## Consequences

- Existing ledger rows and kinds are unchanged. Additions are two nullable columns, new tables, `btree_gist` and new triggers.
- The ledger becomes the only source of eligible balances. The reconciliation invariant, checked nightly per party, market and stream, uses the combined signed position (payable minus receivable): it equals Σ outstanding of open statements + Σ period nets of drafts + Σ unclaimed entries ([`settlement-lifecycle.md` §4.5](../settlement-lifecycle.md#45-worked-example-merchant-m-platform-courier-weekly)).
- Approved compensation and courier pay additions get postings from slice R3 onward. Rows approved earlier are back-posted by a gated, idempotent job (D-040).
- Payment slices keep building P1–P12 as pure builders. Slice R7 registers them in the registry without changing their kinds.
- Every amount, schedule and fee bearer remains configuration. Production stays blocked by D-012/D-013 accounting review and the environment flags.
