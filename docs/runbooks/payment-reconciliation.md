# Runbook: payment reconciliation (T-PAYMENT-005)

A reconciliation case is an outcome the provider has not confirmed, or an anomaly a person must look at. The rule behind every step: **never guess an outcome, and never switch provider after an uncertain one.** Nobody can mark a payment or refund as succeeded; only provider evidence does.

## What runs by itself

The worker job `PaymentReconciliationJob` runs every `sweepSeconds`. It opens cases for stuck states, then asks the provider about the cases that are due, waiting longer after each answer. A lease gives each case to one worker.

| Case kind | What it means | What the job does |
|---|---|---|
| `ATTEMPT_CREATE_UNKNOWN` | Creating the checkout session was not confirmed | Inside the replay window and while the order can still be paid: repeats the create with the same key. Otherwise searches by our metadata |
| `ATTEMPT_UNKNOWN` | A payment has no confirmed outcome (or has been processing too long) | Reads its status at the original provider |
| `REFUND_UNKNOWN` | A refund has no confirmed outcome (or has been processing too long) | Reads it. It never creates a refund |
| `FEE_NOT_REPORTED` | The provider never reported the processing fee of a captured payment | Nothing: the fee follow-up already stopped (see below) |
| every other kind | An anomaly (dispute, unapplied capture, mismatch, failed refund) | Nothing: a person decides |

A case is closed (`PROVIDER_CONFIRMED`) when the provider's answer settles the subject. After `escalateAfterChecks` checks or `escalateAfterSeconds` it becomes `ESCALATED`; checks continue at `maxDelaySeconds`.

Settings are the policy `payments.reconciliation` (platform or market).

## Handling an escalated case

The steps below are on the console under **Finance**, **Payment cases** (procedure 12 of [`support-procedures.md`](support-procedures.md)); the routes are what those screens call.

1. `GET /api/v1/admin/payment-cases?status=ESCALATED` (permission `payments.read`), then `GET /api/v1/admin/payment-cases/:id`. Evidence shows each check: result, status, amount, reference. It never holds card data or checkout URLs.
2. Look the object up in the provider's dashboard using our ids (metadata `attempt_id`, or the refund id in the refund key).
3. If the provider has it: `POST .../:id/recheck` (`payments.reconcile`, recent sign-in). The system applies what the provider says.
4. If the provider holds nothing at all: propose "not found" with `POST .../:id/propose-resolution` and a note. A **different** person approves with `.../approve-resolution` (or `.../reject-resolution`).

"Not found" is refused unless the case is escalated, older than `providerNotFoundMinAgeSeconds`, has `notFoundConfirmations` consecutive not-found checks at least one hour apart, no provider reference was ever stored, and a fresh check at proposal and at approval still finds nothing.

Effects of an approval: the attempt becomes `FAILED` (`PROVIDER_NOT_FOUND`) and the customer may pay again before the deadline; or the refund becomes `FAILED`, its reserve is released, the liability stays and a `REFUND_FAILED` case remains for a person. If the money turns out to have been captured later, it is recorded `UNAPPLIED` and refunded automatically.

## Processing fees (payment-lifecycle §4.7)

Payment events carry no fee. The worker reads the payment again (up to 24 times or 3 days) and books the fee when the provider reports it.

- `FEE_NOT_REPORTED`: the money is captured and correct; only the fee line is missing, so `expense_processing_fees` is too low and `payment_provider_clearing` too high by that fee. Check the payment in the provider's dashboard and the credentials of its config, then `POST .../:id/recheck`. The case closes when the fee is booked. Alert on `max(payments_reconciliation_fee_not_reported) > 0`.
- `FEE_CURRENCY_MISMATCH`: the provider settled the fee in another currency. It is never converted or posted (D-004); Finance records it outside the automatic postings.
- `STATE_CONFLICT` with `FEE_DIFFERS` or `FEE_IDENTITY_MISMATCH`: the recorded fee was not changed. Compare both amounts, or our ids, with the provider's dashboard.

## Error codes from the admin routes

| Code | Meaning |
|---|---|
| `CASE_CHECK_IN_PROGRESS` | The job is checking it now; retry in a moment |
| `CASE_CHECKED_RECENTLY` | A person rechecked it within 10 seconds |
| `PROVIDER_CHECK_INCONCLUSIVE` | The provider could not answer; nothing changed |
| `PROVIDER_OBJECT_FOUND` | The fresh check found it; the answer was applied instead |
| `NOT_FOUND_NOT_APPLICABLE` | The provider has named this object before; it cannot be declared missing |

## Alert: cases waiting for a person

Metric `payments.reconciliation.escalated` (`kind`, `status`), exported by the worker when telemetry is on. No alerting stack is deployed yet (T-OPS-002); this is the rule to install, in Prometheus naming:

```yaml
groups:
  - name: payments-reconciliation
    rules:
      - alert: PaymentCasesEscalated
        # Every worker reports the same count: take the maximum, never the sum.
        expr: max by (kind) (payments_reconciliation_escalated) > 0
        for: 15m
        labels: { severity: ticket }
        annotations:
          summary: 'Payment reconciliation cases are waiting for finance'
          runbook: docs/runbooks/payment-reconciliation.md
```

`payments.reconciliation.checks` counts checks by kind and result; a sustained run of `ERROR` or `INCONCLUSIVE` points at the provider or its credentials.

## If the provider or the job is down

Nothing is lost and nothing is guessed: cases keep their state and are checked when the provider answers again. A refund review case on an attempt keeps holding that attempt's refunds until a person resolves it.
