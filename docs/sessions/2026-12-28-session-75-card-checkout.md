# Session 75: paying by card in the customer app (2026-12-28)

T-PAYMENT-010, D-174. The owner asked for the Stripe flow in test mode. Branch `claude/t-payment-010-card-checkout`.

## Built

- **API:** quotes carry `onlineAvailable`; card may be switched on in tests and on staging, never in production; YER added to Stripe's currency table (two decimals); a fixed page after paying that never claims success. No migration.
- **Customer app:** cash or card at checkout when the server offers it; Stripe's page opens after the order is placed; the order shows its payment and **Pay now**.
- **Admin console:** Stripe's two keys have their own fields. The page saved one unnamed secret before, so Stripe could not be set up there.

## Changed against an earlier rule

ADR-0036 §12a kept card payment inside automated tests until a failed delivery is refunded by itself. It is now open on staging, where only test keys work (D-174). Production is unchanged. On staging, staff still propose that refund by hand.

## Not done

- No run with a real Stripe account: the live suite was skipped (no key).
- Not seen on a phone, and no Android build was made.
- Nothing deployed. Setup: [Stripe in test mode](../runbooks/stripe-test-mode.md).
