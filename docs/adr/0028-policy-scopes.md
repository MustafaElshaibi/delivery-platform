# ADR-0028: More policy scopes

- **Status:** Accepted
- **Date:** 2026-12-05 (session 37)
- **Extends:** ADR-0012. **Implements:** T-CONFIG-005 (DC-001, session 28)
- Numbers 0026 and 0027 are left for the two branches open at the time.

## Decision

- New scopes `COUNTRY`, `REGION`, `SERVICE_AREA`, `MERCHANT`, each with its own foreign key and covered by the subject CHECK. A country has no UUID, so its `subject_id` is derived from the two letters of its code.
- Precedence, most specific first: COURIER, STORE, MERCHANT, SERVICE_AREA, CITY, REGION, MARKET, COUNTRY, PLATFORM. REGION beats MARKET because it is geographically narrower, as CITY already beats MARKET. MERCHANT beats the destination's area because it names one business. This order is an engineering choice the owner can change.
- **No separate ZONE scope.** There is no zone entity: pricing and courier pay already use the service area as the delivery zone, so SERVICE_AREA is that scope. A distinct zone model would be a new decision.
- The resolver fills in the region (from the city) and the country (from the market, else the region). Callers pass the merchant and the delivery area.
- A policy declares a scope only where its callers know that subject, so no override can be saved and then ignored:

| Policies | Scopes besides PLATFORM |
|---|---|
| dispatch.radii, dispatch.timing, order.acceptance | COUNTRY, MARKET, REGION, CITY, MERCHANT, STORE |
| dispatch.escalation | COUNTRY, MARKET, REGION, CITY |
| payment.methods (added in session 38), checkout.quote, customer.cash_orders, delivery.pin, courier.cash_remittance | COUNTRY, MARKET |
| delivery.unreachable, delivery.pin_risk | COUNTRY, MARKET, SERVICE_AREA |

- Money policies (cash limit, PIN cash threshold) get no new scope: a country can hold several currencies.
- Platform only: customer.no_show_review (session 38). Unchanged: merchant.invitation, platform.branding, maps.providers (which got CITY in T-MAPS-007, ADR-0025).

## Consequences

- The dashboard shows the built-in default, the inherited value, the own override and the effective value.
- The inherited value of a scope only includes parents known from that subject: a region view does not include a market's value.
