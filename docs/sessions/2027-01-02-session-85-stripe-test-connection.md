# Session 85: Test connection asks Stripe

2027-01-02, T-PAYMENT-010. Found while card payment was being set up on staging: the test never passed, whatever the keys.

## Cause

`testConnection` marked only the fake provider as healthy. For Stripe it contacted nobody and stored `UNTESTED`, which reads as a failure. The page also dropped the refusal after five tests an hour, so pressing again showed nothing.

## Built

- **Each provider checks itself.** `checkConnection` is a required part of the provider port, so a new adapter cannot forget it. Stripe reads the balance with the saved key and keeps only whether it is test mode; the amounts are not read, stored or logged.
- **Four answers:** accepted, refused, no usable key, no answer. No answer leaves the provider `UNTESTED`, because it says nothing about the key.
- **The result belongs to the tested keys.** Replacing them clears it, also when they are replaced while a test is running.
- The page shows the result, or why the test was refused, under the provider.
- **A route cannot be saved with no provider selected.** That removes the route (the API's rule), and the page did it without a word: on staging card payment stayed off until the route was saved again. Removing is now a button of its own, asked first.
- The page no longer shows "Webhook" and "Reconciliation". Nothing writes them, so they said `NOT_CONFIGURED` beside a webhook that worked.

## Seen on staging

The first order paid with a Stripe test card (2027-01-01, 22:21 UTC): captured, both webhook events processed, no error in the API or the worker. One `FEE_CURRENCY_MISMATCH` case is expected, as Stripe's fee is not in YER.

## Not covered

- The webhook's signing secret. Only an event from Stripe proves it.

## Checks

- API: 1,045 unit, 18 HTTP and 2,119 integration tests pass (17 and 5 skipped; the 17 need a Stripe key).
- Admin console: 221 unit tests and all 60 browser tests pass. After the change to the route form, the payment provider journey was extended and run again.
- Real Stripe with a made-up key answers "refused"; a cut connection answers "no answer". The accepted answer with a real key has not been seen yet: it needs this version on staging.
