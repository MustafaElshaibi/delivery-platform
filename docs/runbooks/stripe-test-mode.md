# Stripe in test mode

How to try card payment on staging (T-PAYMENT-010, D-174). Test money only: the API refuses live keys, and production refuses card payment altogether.

## Before you start

- A Stripe account in **test mode**. Whoever owns it enters the keys on the admin page themselves; keys never go into chat, git or an env file.
- The API, both consoles and the customer app from a version with T-PAYMENT-010.

## 1. Server settings

In `env/api.env`, then recreate the API and the worker:

```
PAYMENT_PROVIDER=stripe
PAYMENT_RETURN_BASE_URL=https://<public API address>/api/v1/payments/return
```

`COMMUNICATION_CREDENTIALS_KEY` must be set: it encrypts the keys.

## 2. The provider (admin console, Payment providers)

1. Add the adapter `stripe` in mode `SANDBOX`.
2. The page shows the path for Stripe's events. In Stripe (test mode) add a webhook endpoint with the public API address in front of it, and choose the events listed on the page.
3. Enter the secret key (`sk_test_…`) and the signing secret of that endpoint (`whsec_…`), and save. They are always saved together.
4. Enable the provider, then **Test connection**: it asks Stripe whether it accepts the secret key. A refused key has to be copied and saved again, with the signing secret. The signing secret itself is proven only by the first event Stripe sends. Five tests an hour are allowed.
5. Save a route: method Card, the market to try, and `stripe` selected under **Ordered providers**. The route must appear in the list. **Remove** beside a route takes it away.

## 3. The market (admin console, Policies)

1. **Online payment window**: 1,800 seconds, 300 seconds of grace, 3 attempts are the values proposed in D-029. A Stripe page stays open for at least 30 minutes.
2. **Payment methods**: turn on card for the one market you want to try.

Card is offered only for an order for now, at a branch that uses platform couriers (D-113, D-056).

## 4. Try it

| Card | What happens |
|---|---|
| `4242 4242 4242 4242` | Paid: the store gets the order |
| `4000 0000 0000 0002` | Refused: the page stays open for another card |
| `4000 0025 0000 3155` | Asks for a confirmation step first |

Any later date and any three digits work. Check also: closing the page without paying and pressing **Pay now** again; letting the time run out; cancelling a paid order before the store accepts it (the refund shows in Stripe).

## Good to know

- An account that settles in another currency reports its fee in that currency. The payment counts, and a payment case `FEE_CURRENCY_MISMATCH` opens for each one, because the books have no exchange rates (D-004).
- Stripe refuses very small charges; the minimum depends on the account's currency.
- A failed delivery of a paid order is not refunded by itself: staff propose the refund.

## Switch it off

Turn card off in **Payment methods**. Leave `PAYMENT_PROVIDER=stripe` until every open payment and refund has ended, so that Stripe's events are still read.
