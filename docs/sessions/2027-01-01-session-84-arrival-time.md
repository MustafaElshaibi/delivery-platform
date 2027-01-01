# Session 84: arrival time as a range

2027-01-01, T-ORDER-018, D-175. The owner asked for a promised arrival time as a range, without compensation when an order is late.

## Built

- **The range:** the branch's preparation time + 8 minutes of handover + 4 minutes for each km of straight line, from a whole five minutes, 10 minutes wide. Policy `order.arrival`, which staff change per market or city.
- **What was shown stays.** The quote stores the range and the order copies it, even if the branch or the policy changes in between. The database refuses a later change.
- **Counted from the acceptance**, because the store may take minutes to answer. Before that the customer reads "35–45 min after the store accepts", afterwards two times.
- **Late** is decided by the server and shown to the customer, the store and staff. Nothing else happens.
- A branch whose address is hidden is measured from its rounded point, so the range does not reveal where it is.
- The new API fields are optional, because the apps' generated client refuses an answer without a required field.

## Open

- The numbers are an estimate. Compare them with real deliveries and adjust the policy.
- Not seen on a real phone.
- The driving time is not a road time; the courier app does not show the due time.
- There is no alert or report for late orders; the admin list marks them.

## Checks

- API: 1041 unit tests, 18 end-to-end, all 138 integration files. Two files failed in the parallel run and passed when repeated alone: `online-payments` (a run stopped halfway had left a payment route in that test database) and `shutdown-order` (a browser suite's worker shared its Redis).
- Schema drift, OpenAPI lint, ESLint, Prettier, types, docs coverage and protected files: clean.
- Customer app 492 tests, courier app 218, `mobile-core` 133. Browser suites: admin 60, merchant 23.
- Pictures of the customer screens in Arabic and of the store's order board were looked at. That showed a board label sticking out of a narrow column, which is fixed.
