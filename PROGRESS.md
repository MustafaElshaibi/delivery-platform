# Progress

_Last updated: 2026-12-31, session 83 (session 59 has one note per task, listed below). Last full handover: [`docs/sessions/2026-12-25-session-58.md`](docs/sessions/2026-12-25-session-58.md)._

This file says where the project stands now. Task detail and evidence are in [`TASKS.md`](TASKS.md), changes in [`CHANGELOG.md`](CHANGELOG.md), and earlier sessions in [`docs/sessions/`](docs/sessions/).

## Latest sessions

- **83, livelier apps and better consoles** (2026-12-31): depth and touch in the customer app, a new admin Overview, a sidebar in the merchant portal, notes after every action, tables as cards on a phone (T-DESIGN-008, T-WEB-023, T-MERCHANT-012); the Branding page shows Wassel's real colours, logos and icons (T-BRAND-004). No migration, no new package. Release the consoles and apps before the API. Not yet seen on a phone. [Note](docs/sessions/2026-12-31-session-83-depth-and-consoles.md)
- **81, production gate for posting rules** (2026-12-30): a production server refuses postings that can wait, and does not offer online payment, until an accountant approves the rules; online orders at store-courier branches post correctly, off by default (T-SETTLEMENT-002). All rules are still development rules. [Note](docs/sessions/2026-12-30-session-81-posting-rules.md)
- **82, Stripe against a real test account** (2026-12-30): the adapter, refunds and webhooks ran against Stripe test mode, and three defects were fixed (T-PAYMENT-007). No migration. Stripe's hosted page and delivery to a real webhook endpoint are not tried yet; production card payments stay disabled. [Note](docs/sessions/2026-12-30-session-82-stripe-test-run.md)
- **79, wrong or missing items** (2026-12-30): customers report an item with a photo, the store and courier answer, and two people decide (T-PAYMENT-009). Development posting rules, off by default and refused in production until an accountant confirms them. One migration. Not yet tried on a real phone. [Note](docs/sessions/2026-12-30-session-79-item-claims.md)
- **80, office and courier cash** (2026-12-30): bank deposits, office counts, courier repayments, extra cash, company transfers and bank charges, each decided by a second person (T-SETTLEMENT-008). Development posting rules, off by default and refused in production until an accountant confirms them. Two migrations. Deploy the API before the console. [Note](docs/sessions/2026-12-30-session-80-office-cash.md)
- **77, payout follow-ups** (2026-12-30): a bank account is verified again after a returned payout (D-052, on by default), the payout provider's webhook secret can be replaced safely, and a bank return can be approved from the console again (T-SETTLEMENT-007). One migration. Deploy the API before the console. Only D-050 is still open. [Note](docs/sessions/2026-12-30-session-77-payout-followups.md)
- **78, checking the reports** (2026-12-30): browser suite, screens and files of T-SETTLEMENT-010 checked, seven defects fixed. No migration. Not yet opened in Microsoft Office. [Note](docs/sessions/2026-12-30-session-78-report-checks.md)
- **Phase 8 accounting choices** (2026-12-30): the owner approved D-173a to D-173l, D-052, D-055, D-056, D-057 and D-060 as development rules. An accountant must still confirm them. See [`docs/open-decisions.md`](docs/open-decisions.md).
- **76, the full map in the apps** (2026-12-28): both apps draw the vector map like the consoles, not only the pictures of Aden and Ad Dali (T-MAPS-008). Apps only: no API change, no migration. Not yet seen on a phone. [Note](docs/sessions/2026-12-28-session-76-full-map-in-apps.md)
- **75, paying by card in the customer app** (2026-12-28): Stripe in test mode, for staging only (T-PAYMENT-010, D-174). No migration. Deploy the API and worker before the console and the apps. Never run with a real Stripe account, and not seen on a phone. [Note](docs/sessions/2026-12-28-session-75-card-checkout.md)
- **74, the courier's name, a call and messages** (2026-12-28): the customer sees who brings the order and can call or write; the courier can write back; staff read a conversation for a complaint, audited (T-DELIVERY-015, D-172). One migration. Deploy the API before the console and the apps. Customers see the courier's own number until calls are switched off. Not yet seen on a phone. [Note](docs/sessions/2026-12-28-session-74-courier-contact.md)
- **73, livelier customer app** (2026-12-28): motion, own drawings, offers nearby, the order's updates with times, a richer order list (T-DESIGN-007); own details, addresses and reviews (T-MOBILE-014). Two new read routes, no migration. Deploy the API before the apps. Not yet seen on a phone. [Note](docs/sessions/2026-12-28-session-73-livelier-apps.md)
- **72, missing admin screens** (2026-12-27): staff set who delivers for a branch and whether its stock is counted, remove a merchant's team member, and see whether file storage works (T-WEB-021). Admin console only. [Note](docs/sessions/2026-12-27-session-72-admin-screens.md)
- **71, Insights page** (2026-12-27): staff see how a market sells and delivers, and keep it as Excel, Word or PDF (T-WEB-020). No migration. Deploy the API before the consoles. D-171 is approved: not Support. [Note](docs/sessions/2026-12-27-session-71-insights-page.md)
- **70, names and what a market still needs** (2026-12-27, merged to `main`): the Geography page corrects misspelt names (T-GEO-014) and lists what each market is missing before it can open, with links to where it is set (part of T-WEB-021). Console only: no API change, no migration. [Note](docs/sessions/2026-12-27-session-70-names-and-readiness.md)
- **68, any country** (2026-12-27, merged to `main`): the console can add any country, with every ISO currency and the country's time zones (T-GEO-013). Migration `20270221100000_iso_currencies` adds rows only. [Note](docs/sessions/2026-12-27-session-68-any-country.md)
- **67, a map for each city** (2026-12-27, merged to `main`): map settings per city, used by both apps and both consoles (T-MAPS-007). No migration. Release the API before the consoles and apps. [Note](docs/sessions/2026-12-27-session-67-city-maps.md)
- **69, insights for staff, API** (2026-12-27): sales, stores, products, customers, delivery times and couriers of a market (T-WEB-020). One index migration. D-171 is approved: not Support. [Note](docs/sessions/2026-12-27-session-69-insights-api.md)
- **68, reports and lists** (2026-12-26): sixteen reports can be previewed and kept as Excel, Word and PDF, in a design staff set themselves (T-SETTLEMENT-010); no console page asks for an internal id any more (T-WEB-019). No migration. Deploy the API before the console. Playwright runs in the checks of pull request 63, not locally (no browser). Not checked: Microsoft Office. [Note](docs/sessions/2026-12-26-session-68-reports-and-pickers.md)
- **60, admin console** (2026-12-26): the overview shows waiting work per role, the menu is shorter and carries counts, people are found by name (T-WEB-018). One new read route, no migration. Deploy the API before the console. Not checked: Playwright and the look in a browser. [Note](docs/sessions/2026-12-26-session-60-admin-console.md)
- **67, stylesheet link of the consoles** (2026-12-27): the Docker images linked a stylesheet that does not exist, so pages opened unstyled for a moment; fixed, and the image build now checks it. Both images were built and opened locally. Not yet on staging.
- **66, merchant sales page** (2026-12-27): owners and managers see how each branch sells (T-MERCHANT-011). One index migration; deploy it and the API before the portal. Next: the same for staff (T-WEB-020) once pull request 63 is merged, then the missing admin screens (T-WEB-021). [Note](docs/sessions/2026-12-27-session-66-merchant-sales.md)
- **65, four map designs** (2026-12-26, same branch as 64): Wassel, Streets (like Google Maps), Delivery and Mono, chosen by picture on the admin Maps page without a release. The owner approved D-163 to D-166: Streets is the default. [Note](docs/sessions/2026-12-26-session-65-map-designs.md)
- **64, our own map, routes and live map** (2026-12-26, merged to `main` 2026-12-27): our own map design in light, dark, Arabic and English; a live map and zone drawing for Operations; a coverage map for stores; a route screen for couriers; road line, estimated time and address search for customers (T-MAPS-003 to 006, ADR-0053). No migration; all off until switched on in the Maps page. **Not tried on a phone, with Photon data, or with the real road data of Aden.** [Note](docs/sessions/2026-12-26-session-64-maps.md)
- **64, monitoring** (2026-12-27): optional monitoring on the server with alerts by email, tried locally with the real API and worker (T-OPS-002, ADR-0052). Not yet on staging. D-170 (a check from outside) is open. [Runbook](docs/runbooks/monitoring.md)
- **63, push in the mobile apps** (2026-12-26, merged to `main`): both Android apps register for push and open the right screen; a courier gets a push for each new offer (T-MOBILE-013, ADR-0051). No migration. Both apps build for Android with the settings, and the courier app without them (built on the staging server, 2026-12-26). On staging (`fed23ba8`, 2026-12-26) Firebase accepted 9 pushes for two delivered orders (6 customer, 2 courier offers, 1 cash hand-in) and the owner saw notifications on their phone. Taps, the end of an offer alert and a change of account are not confirmed on a phone. D-160 and D-161 are approved; D-162 is open. [Note](docs/sessions/2026-12-26-session-63-mobile-push.md)
- **62, security** (2026-12-26): the application's storage and Redis logins can do only what the application needs, a document says who sees each personal field, pnpm updated for a critical advisory (T-SEC-004). An existing server needs new settings once: [deploy-vps.md](docs/runbooks/deploy-vps.md), "Storage buckets". D-061d to D-061f are open. [Note](docs/sessions/2026-12-26-session-62-security-least-privilege.md)
- **61, delivery instructions and fee on cards** (2026-12-25): two buttons at checkout tell the courier to call or not to ring (T-ORDER-017); store cards show the delivery fee (T-PRICING-006). Deploy the migration and the API before the apps and the console. [Note](docs/sessions/2026-12-25-session-61-delivery-choices.md)
- **59, orders for a later time, screens** (2026-12-26): T-ORDER-011 steps 3 and 4: merchant portal, admin console, customer and courier apps. Still off by default: switch it on only after the apps are released and tried on a phone. Release the API and worker first, then the consoles, then the apps. D-140, D-150 and D-151 are approved; the store is also alerted when support cancels (D-140). Notes: [consoles](docs/sessions/2026-12-25-session-59-scheduled-orders-consoles.md), [apps](docs/sessions/2026-12-25-session-59-scheduled-orders-apps.md)
- **60, map improvements** (2026-12-25): the address map refuses a pin outside the delivery area, both apps show more on the map, and an address far from the customer is hinted (T-MOBILE-012). No API change or migration. D-122 is approved (2 km). Maps stay hidden until tiles are switched on ([maps.md](docs/maps.md)). [Note](docs/sessions/2026-12-25-session-60-map-improvements.md)
- **59** (2026-12-25): draft accounting review step 6, tax and documents; D-075 to D-077 are open, D-078 is approved. No code changed. [Note](docs/sessions/2026-12-25-session-59-tax-review.md)
- **59, catalogue import** (2026-12-25): a merchant downloads the menu as CSV, edits it, sees every change and error, and saves all of it at once (T-CATALOG-007). No migration. D-080 and D-081 are open. [Note](docs/sessions/2026-12-25-session-59-catalogue-import.md)
- **59, favourites and order again** (2026-12-25): customers save stores and refill the cart from a finished order at today's prices (T-MOBILE-011). [Note](docs/sessions/2026-12-25-session-59-favourites-reorder.md)
- **59, home banners** (2026-12-25): staff set banners per market; the customer home shows them (T-CONTENT-001). Deploy the API and its migration before the new console and app. D-085 to D-088 are open. [Note](docs/sessions/2026-12-25-session-59-home-banners.md)
- **59, order numbers** (2026-12-25): every order has a unique 8-digit number (T-ORDER-015, D-078, ADR-0050) in the API, both web apps and both mobile apps. Not checked: a real phone, the Arabic screens by eye, how long the migration takes on a large orders table. [Note](docs/sessions/2026-12-25-session-59-order-number.md)
- **59, security findings** (2026-12-25): 21 low findings fixed (T-SEC-004): limits per account, allowed mail servers, a fresh proof before ending a session, security logging. The operator must set `SMTP_ALLOWED_HOSTS` before email settings saved in the console work. [Note](docs/sessions/2026-12-25-session-59-security-findings.md)
- **59, orders for a later time** (2026-12-25): rules for T-ORDER-011; the owner approved all of D-100 to D-116. No code changed. [Note](docs/sessions/2026-12-25-session-59-scheduled-orders.md)
- **59, store reminder** (2026-12-25): a store that has not answered is reminded once; the portal alerts on every page and staff see the waiting orders (T-ORDER-016). Apply the migration before the API and worker, then the consoles. D-120 and D-121 are approved (Support sees the store phone, Finance does not). The approved security decisions (D-095 to D-099, D-117, D-118) are applied too: longer recovery codes, 500 uploads an hour. [Note](docs/sessions/2026-12-25-session-59-store-reminder.md)
- **59, orders for a later time, server** (2026-12-25): T-ORDER-011 step 2, off everywhere by default; no screens yet, so keep it off. Apply both migrations before the API and worker. D-130 to D-134 are approved. [Note](docs/sessions/2026-12-25-session-59-scheduled-orders-server.md)
- **58** (2026-12-25): the customer answers about the recorded cash, courier hand-in order by order, no platform codes at own-courier stores, 3-day wait before stores are paid, store debt limit, order receipt. No posting rule changed. [Note](docs/sessions/2026-12-25-session-58.md)
- **57** (2026-12-24): draft accounting review, fourteen choices by the owner (D-074), six tasks added. No code changed. [Note](docs/sessions/2026-12-24-session-57.md)
- **56** (2026-12-23): any kind of store, customer home by kind, prescription products, search, store pictures, store applications, offers and promo codes, answering a changed order, second factor for store owners, messages by market, real app journeys. [Note](docs/sessions/2026-12-23-session-56.md)
- **55** (2026-12-22, on pull request 47): design system, warm look and bag logo chosen by the owner; customer and courier apps, merchant portal and admin console redesigned; `main` with session 56 merged into it. [Note](docs/sessions/2026-12-22-session-55.md)
- **54** (2026-12-22): finance reports, support tickets in every client, merchant couriers, reviews, refund and payment case screens, hold on outgoing provider money, security self-review with fixes, live order tracking, courier applications, cash-order limits, retention purges, key rotation, account security, courier-specific pay rates, incident evidence with photos from the courier app, message delivery receipts, SMS first for codes, own map tiles for Aden and choosing the address on a map. [Note](docs/sessions/2026-12-22-session-54.md)
- **53** (2026-12-20): courier earnings statements in the courier app. [Note](docs/sessions/2026-12-20-session-53-courier-statements.md)
- **52** (2026-12-19): online payment postings in the posting-rule registry, finance console, merchant statements. [Note](docs/sessions/2026-12-19-session-52.md)

## Current phase

198 of 241 tasks are done, 36 in progress, 3 to do, 4 blocked. On 2026-12-23 Phase 11 (growth), the design system and two tasks in Phases 2 and 10 were added.

| Phase | Done | What is left |
|---|---|---|
| Business policies | 5/5 | – |
| Identity and storage | 3/4 | Application IDs, logo files, flavours (T-BRAND-003) |
| Design system | 4/6 | Customer and courier apps on a phone (T-DESIGN-002, 003) |
| P0 Requirements | 7/11 | Accountant review (T-REQ-005); payment, SMS and map provider research (T-INT-001 to 003) |
| P1 Foundation | 20/20 | – |
| P2 Identity and access | 24/25 | Provider evaluation in Yemen; WhatsApp codes stay off until configured (T-AUTH-016) |
| P3 Geography, merchants, catalog | 24/24 | – |
| P4 Cart, pricing, orders | 16/17 | Distance-based fees (T-PRICING-005) |
| P5 Merchant operations | 7/7 | – |
| P6 Dispatch and delivery | 21/23 | Reversing courier pay already in the ledger (T-DELIVERY-012, D-064); a phone test of incident photos and calculated compensation (T-DELIVERY-014) |
| P7 Notifications and maps | 11/14 | Real delivery tests (T-NOTIFY-007); Photon data and route check in Aden (T-MAPS-004); the new app maps on a phone (T-MAPS-006) |
| P8 Payments and settlements | 14/21 | Accountant approval of the posting rules (T-SETTLEMENT-002); payout provider accounts (T-SETTLEMENT-007); open choices on office cash (T-SETTLEMENT-008); a phone test and the goodwill limit for item claims (T-PAYMENT-009); Stripe's hosted page and a real webhook endpoint (T-PAYMENT-007); paying by card in the app on staging and on a phone (T-PAYMENT-010); opening the report files in Microsoft Office (T-SETTLEMENT-010) |
| P9 Applications | 20/23 | Push with the app closed (T-MOBILE-004); a phone test of the address map (T-MOBILE-009); device tests (T-E2E-001) |
| P10 Performance, security, pilot | 2/12 | T-OPS-001 to 008 and T-SEC-004 in progress; pilot checklist blocked (T-OPS-009) |
| P11 Growth | 18/23 | Delivery instructions, map improvements, store reminder, home banners, favourites and order again, catalogue import, store types, customer home by category, prescription products, search, store pictures, store applications, offers, answering a changed order and picture removal by Operations done; code split waits for the accountant (T-PROMO-002), customer terms for a lawyer (T-ORDER-014); order of work in [`docs/growth-plan.md`](docs/growth-plan.md) |

## Latest verification

Phase 8 with the card checkout (2026-12-31, `be4746db`, one full run without failures or reruns): lint, format, types, rules, build, schema drift and OpenAPI checks pass. API unit 1,034 passed, 17 skipped; API e2e 18; integration 2,112 passed, 5 skipped; web unit 211 admin and 85 merchant; Playwright 59 admin and 20 merchant; Flutter core 126, customer 486, courier 218. The live Stripe suites (17 and 3 tests) passed on `16fd04dd` and were skipped in this run. Run on Node 22, not 24. Not run: a phone, Microsoft Office.

Session 68 (2026-12-26, T-SETTLEMENT-010 and T-WEB-019, on its branch, with `main` including push merged in): lint, format, types, build, rules and OpenAPI checks pass. API unit 950 passed, 3 skipped; API e2e 18; web unit 190 admin and 82 merchant. Integration before that merge: 1,928 passed, 2 skipped, 1 failed in a new test, fixed; after it only the changed suites, 30 passed. Not run: Playwright, the mobile journeys, the Flutter tests, schema drift.

Session 64 (2026-12-26, T-MAPS-003 to 006, on its branch): lint, format, types, rules, OpenAPI and docs checks pass. API unit 931 passed, 3 skipped; API e2e 18; integration 1,913 passed, 2 skipped, 1 failed under load and passed alone (`transactional-email`, not touched here); web unit 166 admin, 82 merchant, 9 map; Flutter core 103, customer 431, courier 212; Playwright 47 admin (one live-map journey after a fix to the test) and 8 merchant. Both console images build. Not run: schema drift (no schema change), mobile journeys, app builds.

Local gate of 2026-12-26 with push (session 63) and the security changes of session 62: lint, format, types, build, schema drift and OpenAPI checks pass. API unit 925 passed, 3 skipped; API e2e 18; integration 1,900 passed, 2 skipped; web unit 159 admin and 82 merchant; Flutter core 96, customer 429, courier 204; Playwright 45/45 admin and 18/18 merchant. Release APKs of both apps built on the staging server. The mobile journeys were not run.

Session 63 (2026-12-26, T-MOBILE-013, on its branch): lint, format, types and rules checks pass; OpenAPI unchanged. API unit 924 passed, 3 skipped; notification and delivery integration suites 650 passed, 2 skipped; Flutter core 96, customer 429 (428 and then one new test, run with its file), courier 204. Not run: e2e, schema drift, web tests, mobile journeys, the Android build.

Local gate of 2026-12-26 with the store alert for support cancellations (D-140) and `main` with delivery instructions (session 61): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 919 passed, 3 skipped; API e2e 18; integration 1,891 passed, 2 skipped; web unit 157 admin and 82 merchant; Flutter core 82, customer 410, courier 186; Playwright 45/45 admin and 18/18 merchant. The mobile journeys were not run.

Local gate of 2026-12-26 with delivery instructions and the fee on store cards added (session 61): lint, format, types, schema drift and OpenAPI checks pass. API unit 916 passed, 3 skipped; API e2e 18; integration 1,885 passed, 2 skipped, 1 failed because of a race in the telemetry probe, fixed and re-run; web unit 155 admin and 77 merchant; Flutter core 78, customer 370, courier 176; Playwright 17/17 merchant; admin 44/44 before the merge of later orders, the order journey after it. The mobile journeys were not run.

Local gate of 2026-12-26 with the screens of orders for a later time added (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 917 passed, 3 skipped; API e2e 18; integration 1,886 passed, 2 skipped; web unit 157 admin and 82 merchant; Flutter core 82, customer 379, courier 176; Playwright 45/45 admin and 18/18 merchant. After the map improvements (T-MOBILE-012) were merged in, which change only the apps, every app check ran again: core 82, customer 399, courier 182. The mobile journeys passed on the apps branch only, not again on the merged code.

Local gate of 2026-12-25 with the server part of orders for a later time added (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 915 passed, 3 skipped; API e2e 18; integration 1,881 passed, 2 skipped (two later-order tests failed first because of old overdue orders in the reused test database; the tests were fixed and their suite run again, 25 of 25); web unit 155 admin and 77 merchant; Flutter core 78, customer 340, courier 166; Playwright 44/44 admin and 17/17 merchant. The mobile journeys were not run.

Local gate of 2026-12-25 with the store reminder and the approved security decisions added (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 898 passed, 3 skipped; API e2e 18; integration 1,848 passed, 2 skipped; web unit 155 admin and 77 merchant; Flutter core 78, customer 340, courier 166; Playwright 44/44 admin and 17/17 merchant. The mobile journeys were not run.

Local gate of 2026-12-25 with the low security findings added (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 897 passed, 3 skipped; API e2e 18; integration 1,835 passed, 2 skipped; web unit 152 admin and 74 merchant; Flutter core 78, customer 340, courier 165; Playwright 43/43 admin and 16/16 merchant. The mobile journeys were not run.

Local gate of 2026-12-25 with the order numbers added (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 890 passed, 3 skipped; API e2e 18; integration 1,824 passed, 2 skipped; web unit 152 admin and 74 merchant; Flutter core 77, customer 339, courier 165; Playwright 43/43 admin and 16/16 merchant. The mobile journeys passed on the order number branch before the merge, not on the merged code.

Local gate of 2026-12-25 with the home banners added (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 887 passed, 3 skipped; API e2e 18; integration 1,818 passed, 2 skipped; web unit 152 admin and 74 merchant; Flutter core 77, customer 339, courier 165; Playwright 16/16 merchant and 42 of 43 admin. The promo code journey failed because its "Market" label also matched the "Supermarket" checkbox; the test now asks for the exact label and passed twice when run alone. The mobile journeys were not run.

Local gate of 2026-12-25 on the catalogue import, favourites and order again, and the tax draft together (session 59): lint, format, types, build, schema drift and OpenAPI checks pass. API unit 883 passed, 3 skipped (no Stripe key); API e2e 18; integration 1,797 passed, 2 skipped, in three parallel parts on separate databases; web unit 149 admin and 74 merchant; Flutter core 77, customer 326, courier 165; Playwright 42/42 admin and 16/16 merchant on the development server. The mobile journeys ran on the favourites branch only. No CI result was awaited.

Local gate of 2026-12-25 on the session 58 branch: lint, format, types, build, schema drift and OpenAPI checks pass. API unit 822 passed, 3 skipped (no Stripe key); API e2e 18; integration 113 of 113 files, 1,762 passed, 2 skipped; web unit 149 admin and 74 merchant; Flutter core 77, customer 310, courier 165; Playwright 42/42 admin and 15/15 merchant; all four mobile journey sets. One merchant journey failed in the first run because it used a debt limit of 0 as a shortcut; it now uses a real debt, and the whole merchant suite was run again. The owner server's CI did not decide this merge.

Pull request 47 with `main` merged, 2026-12-23: API unit 788, e2e 18, integration 1,683 passed with 2 storage tests that need the real storage server, web unit 140 admin and 69 merchant, Playwright 41 admin and 14 merchant on the production builds, Flutter core 77, customer 289, courier 151, all four mobile journey sets. Details are in the session 55 note.

Local gate of 2026-12-23, on `main` before the redesign was merged with it: lint, format, types, build, schema drift and OpenAPI checks pass. API unit 785 passed, 3 skipped (no Stripe key); API e2e passed; integration 109 of 109 files, 1677 passed, 2 skipped; web unit 131 admin and 62 merchant; Flutter core 77, customer 226, courier 134; Playwright 39/39 admin and 14/14 merchant; all four mobile journey sets. The owner server's CI did not decide this merge (session 56 note). Details are in the session 56 note; what each suite covers is in [`docs/testing.md`](docs/testing.md).

## Open issues

- **CI runs in two places since 2026-12-27.** GitHub Actions is on again (the repository is public, so its runners are free) and the owner's Woodpecker server still runs the same checks ([`docs/ci-woodpecker.md`](docs/ci-woodpecker.md)). A branch made before 2026-12-23 must merge `main` first.
- **No posting rule is approved.** Every rule is DEVELOPMENT until an accountant reviews it. A production server refuses the postings that can wait and does not offer online payment, but cash deliveries still post (D-055). Payouts are refused in production unless enabled by a setting.
- **Security review:** 1 high (no second factor for customers and couriers; store owners have one since 2026-12-23, D-061a), 7 medium and 10 low requirements are not met. See [`docs/security-review.md`](docs/security-review.md).
- **Dependencies:** one moderate advisory (`cron-parser` under BullMQ 5) waits for BullMQ 6. The `effect` override stays until Prisma ships a patched version (ADR-0002).
- **Web sessions:** token-refresh de-duplication is per process, so several instances need sticky sessions or a shared store. The merchant web server code is a copy of the admin one, so security fixes go into both.
- **Shared Redis in tests:** realtime tests that share one Redis server can disturb each other (T-E2E-001).
- **Stores hear a waiting order only with the portal open.** After 3 minutes the portal alerts with sound on every page, and staff see the order on the admin Orders page (T-ORDER-016). Stores have no push, SMS or WhatsApp yet; an unanswered order still expires after 8 minutes.

## Not done or not verified

- No production server exists yet; a staging server is mentioned in sessions 63 and 76. Deployment, HTTPS with a local certificate, backups and restore were tried locally only; Let's Encrypt and the firewall rules were not tried (T-OPS-005), and no recovery time is claimed.
- Early versions of both apps ran on one Android phone (last in session 29). Screens built since were not seen on a device, iOS was never tried, and push with the app closed needs a Firebase project.
- The map was built and served on a development machine only; it needs the first server, and its licence points need confirming ([`docs/maps.md`](docs/maps.md)).
- No real SMS, WhatsApp or email message was sent, so production sign-in codes and invitation emails do not work yet (D-019).
- Stripe was tried with a real test account through its API (T-PAYMENT-007). Its hosted payment page and delivery to a real webhook endpoint were not.
- Alerts have rules and tests but no metrics service or alert channel. Load scripts have no measured run on a server.
- The image publishing workflow has never run, and no production key rotation was done.
- Production retention purges stay off until the legal review (D-023).
- The security review is a self-review, not an external audit. The support procedures were not walked through with staff.

## Decisions needed from the owner

Details and recommendations are in [`docs/open-decisions.md`](docs/open-decisions.md).

1. **GitHub billing:** needed only for the Android build and publishing images; the other checks run on the owner's server.
2. **Accounting:** review of the chart of accounts and posting rules before real money (D-012, D-013), the production gate (D-055), and how to reverse courier pay already in the ledger (D-064); tax, tax-inclusive prices, and tax documents (D-075 to D-077).
3. **Security:** second factor, recovery, patch times, paid services, internal encryption (D-061a to D-061f), and step-up on more staff actions (D-059).
4. **Providers:** Stripe eligibility and settlement model (D-018a), SMS and WhatsApp accounts (D-019), an email provider, address search and routing if wanted (D-020), VPS provider (D-026), off-site backup store (D-024).
5. **Legal:** retention periods (D-023).
6. **Commercial amounts,** entered in the dashboard: commission, delivery prices, courier pay, cash limits, compensation.
7. **Identity:** application IDs, logo files, domain and trademark (T-BRAND-003).
8. **Payment and settlement rules:** D-027 to D-034, D-044 to D-054, D-056, D-057, D-060.
9. **Customer and courier rules:** live location wording (D-062), fraud restriction and unresolved debt (D-063), and the customer app's sentence on who sees a review.
10. **Design:** courier tips, subscription and promoted stores (D-073b, D-073c).

## Next recommended tasks

1. Get CI running again (decision 1), then run the full pipeline on `main`.
2. Before the pilot, find why the owner's CI server failed for a short time on 2026-12-23 (session 56 note).
3. Choose the VPS and the off-site store. That unblocks the staging rehearsal, backup drill, alerts and load run (T-OPS-002 to 005, T-OPS-007).
4. Open the provider accounts, then run the real delivery and payment tests (T-NOTIFY-007, T-PAYMENT-007, T-MOBILE-004).
5. Book the accountant's review (T-REQ-005, T-SETTLEMENT-002).
