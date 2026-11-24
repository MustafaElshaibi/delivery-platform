# Payments, ledger, cash, and settlements

> **Status:** [Pending D-011, D-012, D-013, D-018]. Not implemented. This covers the prompt's `payments.md` and `settlements.md`. Sources: plan §8.8, §8.9, §10.4, §10.5, §14.4, §15; TR-A14, TR-A15, TR-A16, TR-B02.
> Plan §14.4 requires the financial model to be reviewed by someone with accounting and operational experience before real settlements run.

## Payment methods

| Method | MVP | Notes |
|---|---|---|
| Cash on delivery | ✅ launch method | Collected by the courier, or by the merchant for store couriers (D-012) |
| Online (wallet or gateway) | ❌ until D-018 | `PaymentProvider` port with a clearly labelled `FakePaymentProvider` for development and tests only, which the config refuses to load in production |

### Provider port (plan §15.1)

```ts
interface PaymentProvider {
  readonly name: string;
  readonly capabilities: { authorizeCapture: boolean; refunds: boolean; partialRefunds: boolean };
  createPayment(input: { paymentId: string; amount: Money; orderRef: string; idempotencyKey: string }): Promise<CreatePaymentResult>;
  verifyWebhook(input: { rawBody: Buffer; headers: Record<string, string> }): Promise<VerifiedPaymentEvent>;
  getPaymentStatus(externalPaymentId: string): Promise<ExternalPaymentStatus>;
  refund?(input: { paymentId: string; amount: Money; idempotencyKey: string }): Promise<RefundResult>;
}
```

### Webhooks and reconciliation

1. The endpoint `POST /payments/webhooks/:provider` reads the **raw body**, verifies the signature, and then parses it.
2. Insert into `payment_events` with UNIQUE `(provider, provider_event_id)`. A duplicate returns `200` and does nothing else (plan §21.2 #4).
3. Validate that the amount, currency and our payment reference match the stored payment.
4. Apply only forward state transitions. A late or out-of-order event is stored but does not regress the status (plan §21.2 #5).
5. Write the outbox event (`payment.succeeded` and so on) in the same transaction. The order moves `PENDING_PAYMENT → PENDING_STORE`.
6. **Reconciliation job:** payments in `PENDING` or `REQUIRES_ACTION` for more than N minutes are polled with `getPaymentStatus`. This covers "success but the API timed out" and "provider unavailable" (plan §23.3).
7. **Payment after expiry or cancel:** the payment is refunded automatically, the incident is flagged, and it appears in the admin finance queue.
8. **Daily provider report:** imported and matched against `payments`. Mismatches are listed for finance.

### Refunds

- A refund is a separate aggregate with a reason, the actor (requires the `FINANCE` permission), an idempotency key, and an audit entry.
- The sum of refunds can never exceed the amount captured, enforced by a check inside the transaction with the row locked.
- Partial refunds post reversing ledger entries for the refunded portion only (plan §21.2 #12).

## Ledger (proposed double-entry, D-013)

- `ledger_accounts`:
  - per party: `merchant:{id}:payable`, `courier:{id}:cash_in_hand`, `courier:{id}:payable`
  - system: `platform:revenue:commission`, `platform:revenue:delivery_fees`, `platform:expense:discounts`, `platform:cash_clearing`, `customer_receivable`, `refunds_payable`
- `ledger_transactions`: one per business event. `UNIQUE(source_type, source_id, kind)` makes posting idempotent.
- `ledger_entries`: `account_id`, `direction` (DEBIT or CREDIT), `amount_minor > 0`, `currency`. A deferred trigger enforces Σ debits = Σ credits per transaction. Rows are immutable, and corrections are reversing transactions.

### Illustrative postings (amounts symbolic; rules pending D-011 and D-012)

**Cash order delivered by a platform courier, model A in D-012.** Subtotal S, delivery fee F, commission C (merchant-funded), courier payout P.

| Event | Debit | Credit |
|---|---|---|
| Delivered and cash collected (S + F) | courier cash_in_hand S + F | merchant payable S − C; platform commission revenue C; platform delivery fee revenue F |
| Courier payout accrued | platform delivery cost P | courier payable P |
| Courier remits cash to the platform | platform cash_clearing | courier cash_in_hand |
| Merchant settlement paid | merchant payable | platform cash_clearing / bank |

**Cash shortage or overpayment.** `cash_collections` records the expected and collected amounts. A discrepancy needs a reason and a finance approver, and posts to `courier:{id}:receivable` or a suspense account.

## Settlements

- A settlement period (weekly by default, pending D-011) produces `settlements` per merchant and per courier, built from ledger balances at the cutoff time.
- **Lifecycle:** `DRAFT → APPROVED (finance; four-eyes if D-017b) → PAID (payment reference recorded) → CLOSED`.
- **Statement totals** must equal the ledger account movements for the period. This is a reconciliation test.
- **Discrepancies** are handled with adjustment transactions. A posted settlement is never edited.
