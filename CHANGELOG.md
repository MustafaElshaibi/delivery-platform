# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions will follow SemVer once the API is consumed by released clients.

## [Unreleased]

### Added (2027-01-01): courier due time and late order alerts (T-ORDER-019, D-175)

- **Courier app:** the offer and the current delivery say when the customer expects the order, and say calmly when that time has passed.
- **Admin console:** a "Late orders" list on the Orders page (store phone, courier, minutes late), on the overview and in the menu count. It is a list inside the console: no SMS, email or push.
- Nothing happens to a late order by itself: no compensation, cancellation, reassignment or pay effect.
- **API:** `GET /admin/orders/late`, optional `arrival` on the courier's offer and current delivery, and the staff work `ORDERS_LATE`.
- No migration. Release the API before the admin console; the courier app works with an older API.

### Added (2027-01-02): receipts as PDF; orders paid by card say so (T-ORDER-014, T-PAYMENT-010, T-MOBILE-007)

- **Receipt as PDF** in the platform's logo and colours, in Arabic or English: print, save or share it in the customer app, print or download it in the merchant portal. The staff texts of reports (header, footer, signatures) never appear on it.
- **Fixed, customer app:** an order paid by card said "Total to pay" and "Card payment"; it now says "Total" and "Paid by card".
- **Fixed, courier app:** an order paid by card showed "Cash to collect 0.00" and asked for cash at the door; it now says "Paid online" and asks for none.
- **Fixed, courier app:** "Location not sent yet" after a refresh while on duty. The last time is kept and a position is sent at once.
- **API:** `GET /orders/:orderId/receipt/file` and `GET /merchant/orders/:orderId/receipt/file`; optional `paymentMethod` on the courier's offer and delivery. No migration. Release the API first.
- **New package:** `printing` 5.16.0 in the customer app, for the phone's print and share screens.

### Fixed (2027-01-02): Test connection asks Stripe (T-PAYMENT-010)

- **Admin console, Payment providers:** the button never contacted Stripe and always left `UNTESTED`. It now asks Stripe whether it accepts the saved secret key and says what was found: accepted, refused, no usable key, or no answer. A refused test (too many, sign-in needed) is no longer silent.
- Replacing a provider's credentials clears the result of the last test.
- A route can no longer be saved with no provider selected, which removed it silently. Removing a route is its own button, with a question first.
- The page no longer shows a webhook and a reconciliation status, which nothing ever updated.
- **API:** `POST /admin/payment-providers/:id/test-connection` also returns `result`. No migration. Deploy the API before the console.

### Added (2027-01-01): arrival time as a range (T-ORDER-018, D-175)

- **Customer app:** store cards and the store page say about when an order arrives ("35–45 min") instead of the preparation time alone; checkout says it before ordering; the order, the home card and the order list show two times once the store accepts, and say when it is late.
- The range is the branch's preparation time, the way by straight line and the handover. It is counted from the store's acceptance. The order keeps the range its customer was shown, whatever changes later. A late order brings no compensation. Orders for a later time keep their window.
- **Merchant portal and admin console:** the same time on the order, in red when it is late; late orders stand out in the admin list. Long labels on the store's order board stay inside their column.
- **Staff setting** `order.arrival` (platform to city): on or off, minutes a km, handover, width. On by default.
- **API:** optional `arrival` on stores, quotes and orders; `GET /stores/:storeId` takes `lat` and `lng`.
- Migration `20270226100000_arrival_range` (new empty columns). The apps work with an older API, so they can be released in any order.

### Fixed (2026-12-31): the Branding page shows the platform's own identity (T-BRAND-004)

- The built-in colours were an old teal palette, which no app used. They are now Wassel's: `#D13B00`, `#411517`, `#FFC629`. A server where the teal palette was saved is read the same way.
- The page shows the logos, app icons and colours in use, and offers them as PNG and SVG. Files: `packages/design-system/assets/brand`.
- A short description in both languages is built in. Support phone, email, links and legal name stay empty until staff fill them in.
- Reports (preview, PDF, Word, Excel) carry the Wassel logo until another is uploaded, while the platform keeps its name.
- **Release the consoles and the apps before the API.** An app installed earlier reads the new colours as chosen ones and tints itself with them until it is updated: the courier app most visibly, in a shade of honey. No migration.

### Added (2026-12-31): livelier apps and better consoles (T-DESIGN-008, T-WEB-023, T-MERCHANT-012)

- **Customer app:** a bag in 3D that turns by hand (empty cart, no favourites, order sent or delivered), kind tiles that press down, offers that lean and banners that turn, amounts that roll, and an add button that ends in a tick. The bottom bar of the customer and courier apps has a sliding marker. Nothing moves where the phone asks for less motion.
- **Admin console:** a new Overview with waiting work and the week of the busiest market. On a phone the menu, search, language and sign-out fit, and wide tables become cards.
- **Merchant portal:** a sidebar instead of tabs (bottom bar on a phone), a branch switcher, a count of waiting orders, and today's and the week's figures on the home page for those who may see sales.
- **Both consoles:** a note after every action, good or bad; loading in the shape of the page.
- **Fixed:** some forms showed the server's raw validation answer; an address with an unknown id did the same.
- No API change, no migration, no new package.

### Added (2026-12-30): production gate for posting rules (T-SETTLEMENT-002, D-055 to D-057, D-060)

- **Changed behaviour with `NODE_ENV=production`, in every market** (not with `NODE_ENV=staging`)**:** postings that can wait are refused with 422 `POSTING_RULE_NOT_APPROVED` until an accountant approves their rule, online payment is not offered while its completion rule is unapproved, and a new market cannot be activated. Cash deliveries, pickups, captures, refunds paid out and payouts still post.
- Market readiness shows which posting rules and online payment rules are missing approval.
- Online payment at branches with their own couriers, off by default per market (`payments.online_store_courier`).
- The provider's fee on a capture that does not match its order is recorded once, as a processing expense.
- No rule is approved yet: all of them stay development rules.

### Fixed (2026-12-30): card payments in Stripe test mode (T-PAYMENT-007)

- Retrying the start of a payment no longer fails when the payment window is short.
- The customer is charged in the order's currency: Stripe's currency conversion is off.
- A payment page Stripe refuses to create is reported as refused at once. A conflict or lock timeout still counts as unknown, because the page may exist.
- Found by running the adapter, refunds and webhooks against a real Stripe test account. Production card payments stay disabled. No migration.

### Added (2026-12-30): wrong or missing items (T-PAYMENT-009, D-173)

- **Customers** can report a wrong or missing item on a delivered cash order, with a photo and inside the time limit. The store and the courier answer. One person proposes the result and another approves it.
- **Money back:** the server computes the amount, never more than was paid for the item, and it is paid through the usual two-person cash or bank refund. The store may offer to send the item instead. When the store is at fault it bears the amount, less the commission it gets back; a store already paid has it deducted from its next statement.
- Screens: Finance, Item claims (admin), Item claims (merchant), the order page (customer app) and Item reports (courier app).
- Off by default per market (`orders.item_claims`), and refunds are refused in production until `ITEM_CLAIM_REFUNDS_PRODUCTION_ENABLED=true`: no accountant has confirmed the posting rules. Goodwill stays off until the owner sets an amount.
- **Fixed:** on a phone, the merchant console keeps the open tab in view.
- API: account `expense_customer_refunds`, field `sellsFood` on store types, migration `20270224100000_item_claims`. Deploy the migration and the API before the consoles and the apps.

### Added (2026-12-30): office and courier cash (T-SETTLEMENT-008, D-173)

- **Finance, Office cash** (Arabic and English): bank deposits in transit, office counts, a courier repaying a debt or bringing missing cash, extra cash, transfers with the company books, and bank charges. One person records and another decides. Off by default per market (`accounting.office_cash`) and refused in production until `OFFICE_CASH_PRODUCTION_ENABLED=true`: no accountant has confirmed the posting rules.
- **Company transfers** out are limited to money the platform earned and does not owe to anyone.
- **Changed:** in a market that uses any of these records, no payout or refund can take more cash from the office than the books hold. The review of a cash shortage covers only what the courier has not brought yet, and waits while brought cash is unconfirmed.
- API: `/api/v1/admin/office-cash`, permissions `office_cash.record` and `office_cash.approve`, field `broughtMinor` on cash differences. Migrations `20270225100000_office_cash_types` and `20270225110000_office_cash_records`. Deploy the migrations and the API before the console.

### Added (2026-12-30): payout follow-ups (T-SETTLEMENT-007, D-052)

- **After a bank return** the account must be verified again before the next payout is prepared, approved or sent. The admin console shows why and links the returned payout. Policy `settlement.destination_after_return` is on by default; a market can turn it off.
- **Payout provider accounts:** the webhook secret is stored encrypted and can be replaced while the old one still works for up to 7 days (`/admin/settlements/payout-providers`, no screen yet). `PAYOUT_WEBHOOK_SECRET` still works until a secret is stored.
- **Fixed:** a proposed bank return can now be approved from the admin console.
- API: destination status `REVERIFICATION_REQUIRED`, fields `reverificationRequiredAt` and `reverificationPayoutId`, error `PAYOUT_DESTINATION_REVERIFICATION_REQUIRED`. Migration `20270223100000_payout_followups`. Deploy the migration and the API before the console.

### Fixed (2026-12-30): report files and preview (T-SETTLEMENT-010)

- **Preview:** a long or wide report no longer widens the page, and a small logo shows as it does in the files.
- **PDF and Word:** a figure or a column title is no longer cut over two lines; very crowded tables use smaller text instead.
- **Excel:** any report title works as a sheet name, texts such as `_x0041_` show as typed, and column widths fit every row.
- Reversals and manual adjustments are named in Arabic and English instead of shown as codes. No figure changed, no migration.

### Changed (2026-12-28): the full map in the phone apps (T-MAPS-008, ADR-0053)

- **Customer and courier apps:** the map shows every place the platform's vector map holds, with streets and names, instead of only the area drawn as pictures. A delivery address can be chosen anywhere; whether we deliver there is still the server's answer.
- If a phone cannot load or draw it, the pictures are shown as before.
- The apps grow by a map engine of 12 to 16 MB. No API change, no migration.

### Added (2026-12-28): paying by card, in test mode (T-PAYMENT-010, D-174)

- **Customer app:** where the server offers it, checkout asks **Cash on delivery** or **Card**. The order is placed, then Stripe's page opens over the app. An order that waits for its payment shows until when to pay and **Pay now**; the app asks the server after the page closes and never claims a payment itself.
- **Admin console, Payment providers:** Stripe's secret key and signing secret have their own fields, with the address and events for Stripe's webhook. Before, the page saved one unnamed secret, which Stripe could not use. Live keys are refused before they are sent.
- Card payment can be switched on for a market on staging, not in production. Stripe accepts Yemeni rials (two decimals).
- API: quotes add `onlineAvailable`; `GET /payments/return/orders/:orderId/payment` is the fixed page after paying (`PAYMENT_RETURN_BASE_URL`). No migration. Deploy the API and worker before the console and the apps: the new app needs `onlineAvailable`.

### Added (2026-12-28): the courier's name, a call and messages (T-DELIVERY-015, D-172)

- **Customer app:** while a courier has the order, its page shows their first name and vehicle, with **Call** and **Message**.
- **Courier app:** **Message** next to the call, with the number of new messages. The app says what the customer may see.
- Both sides get one notification while messages wait, never with their text. A conversation ends with the delivery, and a new courier never sees the one before.
- **Admin console:** the order page shows what they wrote, on request; each reading is in the audit log. New policies: **Customer contact with the courier** (name, call and messages, per market) and how long the text is kept (90 days).
- The call uses the courier's own number. There is no masked number: that needs a paid provider.
- API: `GET /orders/:orderId/courier`; `GET`/`POST /orders/:orderId/messages` and `/seen`; the same under `/courier/deliveries/:deliveryId`; `GET /admin/deliveries/:deliveryId/messages`; `/courier/deliveries/current` adds `messages`. Migration `20270222100000_delivery_messages` adds one table. Optional setting `ACCOUNT_DELIVERY_MESSAGES_PER_HOUR` (120). Deploy the API and worker before the console and the apps.

### Added (2026-12-28): livelier apps, and functions no app offered (T-DESIGN-007, T-MOBILE-014)

- **Customer home:** the search hint takes turns between what can be searched, kinds of store have their own drawings, banners move on until they are touched, **Offers near you** shows open stores with a running offer, and the current order shows as a road with its stops.
- **My orders:** filters for food and for shops, the store's logo and Arabic name, the amount, and the items on request.
- **An order:** when the store expects to have it ready, all updates with their times, and paper falling when it arrives.
- **My details** (both apps): name, phone and email. A new phone or email needs the password and a code. Couriers cannot change their name here.
- **Addresses:** edit, delete and choose the default. **Stores:** read the reviews.
- **Courier app:** a new offer slides in, the delivery shows its stops, and loading shows an outline of the page.
- Nothing moves where the phone asks for less motion or a screen reader is on.
- API: `GET /orders/:orderId/timeline`; public `GET /store-offers`; `GET /orders` rows add the store's Arabic name, logo and icon, items, `readyAround` and `currencyExponent`; `GET /orders/:orderId` adds `readyAround`. No migration. Deploy the API before the apps.

### Added (2026-12-27): admin screens for functions that had none (T-WEB-021)

- **Merchants**, a branch's **Settings**: who delivers its orders, and whether its stock is counted. Each choice says what it changes for customers and the store.
- **Merchants**, **Members**: remove a person after a question. The last owner stays.
- **Administration, File storage** (`audit.read`): whether files can be uploaded and opened.
- Fixed: on a phone, the email field of an invitation was too narrow to use.
- Admin console only: no API change and no migration.

### Fixed (2026-12-27): sales charts in Arabic on a phone

- The day names under a week of sales ran into each other, in the merchant portal and on the Insights page. They are dates now.

### Added (2026-12-27): correct names, and see what a market still needs (T-GEO-014, T-WEB-021)

- Geography page: **Rename** on every country, region, market and city, and on each delivery area of a city. The codes never change.
- **What is missing?** on every market: what is set and what is not before it can be activated, each with a link to the page where it is set, for staff who may open that page.
- Console only. No API change, no migration.

### Added (2026-12-27): add any country in the console (T-GEO-013)

- Geography page: **Add a country** offers every country of the world and fills in its names and dialling code. Before, only the seven seeded countries could be used from the console.
- Markets can use every ISO 4217 currency in use (155). The form shows a list instead of a text field, nothing is chosen in advance, and it says what the cash rounding means in that currency.
- Cities: the time zones of the market's country are offered, and a single one is filled in. Changing the market clears the region.
- API: `GET /admin/geo/choices`. Migration `20270221100000_iso_currencies` (adds rows only).

### Added (2026-12-27): a map for each city (T-MAPS-007)

- The Maps page has settings for a city as well as for a market and the platform. A city's own go first, then its market's, then the platform's.
- The customer and courier apps and the merchant portal show the map of the city they are about; before, they knew only the platform's map. "Use my location" on the address map opens the map of the city the customer is in.
- Admin live map: a market with several cities has a city choice.
- API: `GET /maps/tiles` takes `cityId` or `lat` and `lng`; place search, reverse search and routes use the city's settings. `cityId` added to the areas of `GET /admin/dispatch-map/places` and to both `coverage-map` answers. No migration.
- **Release the API before the consoles and apps:** an older API refuses the new parameters, and the app then shows no map. Older apps keep the platform's map.

### Added (2026-12-27): Insights page for staff (T-WEB-020)

- Admin console, **Insights**: sales, orders, customers, best and losing stores, best products, delivery times and couriers of a market, city or store over 7, 30 or 90 days or chosen dates (92 days at most), beside the period before.
- The same figures can be previewed and downloaded as Excel, Word or PDF, in Arabic and English.
- API: `days` instead of dates on `/admin/insights/*`, `GET /admin/insights/document` and its `/file`, `GET /admin/choices/cities`. No migration.
- Fixed in every Arabic report: the period now reads from its first day to its last; it read the other way round. In PDF files, the line under the title of later pages no longer runs through the text.

### Added (2026-12-27): business figures for staff, API (T-WEB-020)

- `GET /admin/insights/sales` and `GET /admin/insights/delivery`: a market, city or branch over up to 92 days, beside the period before.
- New staff permission `insights.read` for Operations, Finance and the super admin.
- Migration `20270221100000_insights_indexes` adds an index on `orders` and one on `deliveries`; writes to each table wait while its index is built.

### Added (2026-12-26): reports to print, and lists instead of ids (T-SETTLEMENT-010, T-WEB-019)

- Every finance report has a preview and can be downloaded as Excel, Word or PDF, in Arabic and English. The figures are those of the page; the CSV downloads stay.
- **Report design** (Setup, `branding.manage`): logo, company details, header, footer, colour, paper, signatures, and what each report shows, with a live sample. Nothing is printed for an empty field.
- Wherever the console asked for an internal ID, a country code or an event type, it now shows the list to choose from.
- Fixed: courier cash and cash reconciliation no longer show amounts with the wrong number of decimals while, or when, the currency cannot be read.
- Fixed: on the finance and ledger pages, a second choice made quickly no longer undoes the first one.
- API: `GET /admin/choices/*`, `GET /admin/accounting/report-documents/{report}`, document routes for statements, payouts, money under way and cash reconciliation, `/admin/report-design/*`, `GET /admin/audit-logs/terms`, `GET /admin/failed-jobs/event-types`. New policy `platform.report_design`. No migration, no new package.

### Changed (2026-12-26): easier admin console (T-WEB-018)

- The overview shows the work waiting for the signed-in role, each count leading to its page, then today's orders and the last 7 days per market. It showed three delivery counts before, and nothing to Finance.
- The menu puts daily work first, folds setup and administration, and shows how much waits behind each link. "Go to…" (Ctrl+K) opens a page by name or an order by number.
- Courier cash and Users find people by name; an internal ID is no longer needed. Merchants can be searched and filtered. Finance pages are grouped.
- Filters survive Back. Market pages open by themselves when there is one market. A lost connection says so instead of showing an empty list. Browser tabs carry the name of their page.
- API: `GET /admin/overview` (`orders.read`). No migration.

### Fixed (2026-12-27): consoles opened without their styles for a moment

- In the Docker images, the first HTML of both consoles linked a stylesheet that does not exist (404); JavaScript then loaded the right one. Tailwind read the client build output during the server build, because the image has no `.gitignore`. The stylesheets now exclude `dist/`.
- The image build fails when a page links a file that was not built (`infrastructure/docker/web/check-assets.mjs`).
- Release: rebuild the two console images. No migration, no new setting.

### Added (2026-12-27): sales page in the merchant portal (T-MERCHANT-011)

- Each branch has a **Sales** page for its owner and managers: sales, delivered orders, average order and lost orders beside the period before, sales per day, busy hours, best products, what became of the orders, and how fast the store is. Periods: today, 7, 30 and 90 days.
- API: `GET /merchant/stores/:storeId/sales`, merchant capability `sales.view`.
- Migration `20270220100000_orders_store_placed_index` adds an index on `orders`; writes to the table wait while it is built. Deploy the migration and the API before the portal.

### Added (2026-12-26): our own map design, road routes, live map (T-MAPS-003 to 006, ADR-0053)

- Everything stays off until it is switched on in the admin Maps page. No migration. Release the API first, then the consoles, then the apps.
- **Map:** our own design in light and dark, Arabic and English. The consoles draw a vector map, the apps show the same map as pictures. `deploy/maps/build.sh` builds both; tile addresses may hold `{style}`, and older addresses keep working.
- **Four map designs** (Streets, the default, Wassel, Delivery, Mono), chosen by picture on the admin Maps page; changing one needs no release. New policy field `tiles.design` and `{design}` in the addresses.
- **Admin console:** a live map of couriers, open deliveries, stores and zones, where Operations opens a delivery (audited) and assigns a courier. Delivery zones are drawn on the map.
- **Merchant portal:** a map of where the branch delivers, read-only (D-163).
- **Courier app:** a full-screen route with the next turn, time and distance left, and a new route when the courier leaves the way.
- **Customer app:** the way and an estimated time while the order is coming, and address search on the map.
- **API:** `GET /maps/search`, `/maps/reverse`, `POST /courier/deliveries/:deliveryId/route`, `GET /admin/dispatch-map` (with `/places` and `/deliveries/:deliveryId`), `GET /merchant/stores/:storeId/coverage-map`, `GET /admin/stores/:storeId/coverage-map`; new fields on `/maps/tiles` and order tracking.
- **Operators:** optional `compose.maps.yaml` (OSRM, Photon), `MAPS_OSRM_URL`, `MAPS_PHOTON_URL`. Road distances are estimates and are never used for fees or pay.

### Added (2026-12-27): monitoring with email alerts, optional (T-OPS-002)

- `deploy/compose.monitoring.yaml` watches the sites, server, database, Redis, queues, money and dispatch, and sends an email when something breaks and when it is solved. Setup: [monitoring runbook](docs/runbooks/monitoring.md). Not started unless added.
- Three new alerts: a console that does not open, an exporter that does not answer, low memory.
- **Operators:** the start command of Redis changed, so the next `up -d` restarts it once. `REDIS_MONITOR_PASSWORD` in `env/data.env` is new and may stay empty.

### Added (2026-12-26): push notifications in the apps, and for new delivery offers (T-MOBILE-013)

- Customer and courier Android apps, when built with the Firebase settings: they register the device, open the right screen on a tap and remove the device at sign-out. Without the settings nothing changes.
- A courier gets a push for each new offer, with no personal data, that ends with the offer.
- A device token that FCM names as invalid in an `invalid-argument` answer is now revoked; other such answers keep it, as before.
- No migration and no new server setting: `FIREBASE_SERVICE_ACCOUNT_JSON` on the worker turns sending on. Build settings: [the phone runbook](docs/runbooks/mobile-apps-on-phone.md). Both apps build for Android; not tried with real Firebase delivery or on a phone.

### Security (2026-12-26): least privilege for storage and Redis, and more (T-SEC-004)

- **Operators:** the application's storage login is limited to its two buckets, and its Redis login has no administration commands. The bucket command has its own login (`env/storage-setup.env`, `STORAGE_SETUP_*` in `env/data.env`) and is now `docker compose … --profile storage-setup run --rm storage-setup`. Steps for an existing server: [deploy-vps.md](docs/runbooks/deploy-vps.md).
- pnpm 12.30.1, for a critical advisory in 12.4.2 (GHSA-jg5c-8mvg-5wph).
- Admin console: the text staff search for no longer appears in a URL in the browser.
- The files domain sends `object-src 'none'`.
- [`field-access.md`](docs/field-access.md) says who reads and writes each personal field; `pnpm openapi:lint` checks that new ones are added.

### Added (2026-12-25): delivery instructions and the delivery fee on store cards (T-ORDER-017, T-PRICING-006)

- Checkout has two optional buttons, "Call on arrival" and "Don't ring the bell". The assigned courier, the customer's order page and the admin order page show the choice.
- Store cards show the delivery fee, or "Free delivery", in the store list, search and favourites.
- API: `deliveryInstructions` on `POST /orders`, in the order's `address` and in the courier's current delivery; `deliveryFeeMinor` on store cards. Migration `20270219100000_delivery_instructions`. Deploy the migration and the API before the apps and the console: the new courier app and console expect the field.

### Added (2026-12-26): orders for a later time, screens (T-ORDER-011)

- Off by default. Release the API and worker first, then the web consoles, then the apps.
- Customer app: choose a day and a one-hour window at checkout where the store offers it (also while the store is closed), see the window on orders and the receipt, and cancel an accepted later order until its deadline. Courier app: the window on the offer and the current delivery.
- Merchant portal: settings, an Upcoming list, alerts to start cooking and about accepted orders that the customer or support cancelled (D-140), and a warning before a closure or pause that affects later orders.
- Admin console: permission per store type and market, a filter, the window on orders, and a list of later orders that need attention.
- API: `GET /merchant/orders/to-start`, `GET /merchant/orders/cancelled-alerts`, notification types `ORDER_CANCELLED_BY_CUSTOMER` (D-134) and `ORDER_CANCELLED_BY_SUPPORT` (D-140) for store members.

### Added (2026-12-25): map improvements in the apps (T-MOBILE-012)

- Customer app: choosing an address says when nothing delivers there and no longer saves it; checkout shows the address on a map and lets the customer change it; an address more than 2 km from the customer is hinted (D-122), only when they already allowed their location.
- Courier app: a small map of the store and the customer in the active delivery.
- The map code moved to `packages/mobile-core` (`map.dart`). No API change. Without a tile source the apps show no map, as before.

### Added (2026-12-25): orders for a later time, server (T-ORDER-011)

- Off by default (policy `order.scheduled`, permission per store type and market, store switch). Customers can choose a one-hour window up to 3 days ahead; cash only. No screens yet: keep it off.
- API: `GET /checkout/windows`, `windowStartsAt` on the quote, `deliveryWindow` on order, quote, receipt and courier reads, `cancellationDeadline`, `customerCanCancel`, status `SCHEDULED`, later-order settings routes for stores and staff, `GET /merchant/orders/upcoming` and `/affected`, `GET /admin/orders/later-attention`, notification types `ORDER_SCHEDULED_ACCEPTED` and `ORDER_MAY_BE_LATE`.
- A customer may cancel an accepted later order until its cancellation deadline; preparing is refused before it.
- Migrations `20270218100000_scheduled_orders`, `20270218110000_quote_cancellation_deadline`.

### Added (2026-12-25): reminder for unanswered orders (T-ORDER-016)

- A store that has not answered an order by its reminder time is reminded once. The merchant portal shows an alert with sound on every page, and the order board puts waiting orders first. Staff see unanswered orders on the admin Orders page; Operations and Support also see the store phone (D-121).
- API: `GET /merchant/orders/waiting`, `GET /admin/orders/awaiting-answer`, notification type `ORDER_AWAITING_ANSWER`. `GET /merchant/orders` returns every waiting order first. Migration `20270216100000_order_reminders`.

### Changed (2026-12-25): approved security decisions (D-095, D-099, D-117)

- New recovery codes are longer (28 characters in groups of four). Codes issued earlier still work.
- The courier app forgets the last incident reference at sign-out. `ACCOUNT_UPLOADS_PER_HOUR` defaults to 500.

### Security (2026-12-25): low findings of the security review (T-SEC-004)

- Limits per account on changes, orders, support tickets and messages, and uploads (429 `RATE_LIMITED`, `ORDER_HOURLY_LIMIT`, `SUPPORT_HOURLY_LIMIT`, `UPLOAD_HOURLY_LIMIT`; `ACCOUNT_*` settings). Migration `20270214100000_account_quota_indexes`.
- SMTP settings saved in the admin console only reach hosts and ports the operator lists (`SMTP_ALLOWED_HOSTS`, `SMTP_ALLOWED_PORTS`; `SMTP_HOST_NOT_ALLOWED`, `SMTP_PORT_NOT_ALLOWED`). **A deployed environment with no list refuses them all.**
- `DELETE /me/sessions/:sessionId` needs a recent proof of identity. New operator command `sessions:revoke-all`.
- Refused requests and authentications are logged as security events; new metric `security.request_refused`.
- Recovery codes are stored with Argon2id. Plain HTTP is refused on the API domain and for uploads. Private downloads are `no-store`.

### Added (2026-12-25): unique order numbers (T-ORDER-015)

- Every order has a unique 8-digit number, shown on receipts, in all apps and consoles and in notifications. Staff can search by it, also with Arabic digits. The migration `20270212100000_order_numbers` numbers existing orders; it rewrites the orders table under a lock.
- API: `orderNumber` in every response that shows an order. References are no longer made from the order id. The statement lines CSV has a new `order_number` column after `order_id`.

### Added (2026-12-25): home banners per market (T-CONTENT-001)

- Staff with `banners.manage` (Super Admin, Operations) set banners in the admin console: picture, text in Arabic and English, optional link to a store or store type, period and order. Every change is audited. The customer home shows the running ones.
- API: `GET /banners`, `/admin/markets/:marketId/banners`, `/admin/markets/:marketId/banner-targets`, `/admin/banners/:bannerId` and `/removal`; public upload purpose `HOME_BANNER`. Migration `20270210100000_home_banners`.

### Added (2026-12-25): favourite stores and order again (T-MOBILE-011)

- Customers save stores and refill the cart from a finished order at today's prices. The app says what was left out or reduced and which prices changed. Arabic and English.
- API: `GET /me/favourite-stores`, `GET /me/favourite-stores/ids`, `PUT` and `DELETE /me/favourite-stores/:storeId`, `POST /orders/:orderId/reorder`. Migration `20270208100000_favourite_stores`.

### Added (2026-12-25): catalogue import from a file (T-CATALOG-007)

- A merchant imports a branch's menu from a CSV file in the merchant portal, with a checked preview and one all-or-nothing save. Products are matched by id and never deleted.
- API: `GET /merchant/stores/:storeId/catalog/import/file`, `POST …/catalog/import/preview`, `POST …/catalog/import`. The two POST routes accept bodies up to 1 MB. No migration.

### Changed (2026-12-24): couriers hand in cash order by order (T-SETTLEMENT-009, part 1)

- **Breaking:** `POST /admin/couriers/:courierId/cash/handovers` takes `paymentIds` with `amountMinor`; the amount-only form is gone. Each hand-in has a numbered receipt (`CR-000123`, printable) and lists its orders; a shortage lists its orders too.
- Couriers see "My cash" in the courier app, get a notice and confirm or dispute each hand-in once. Finance sees disputed and unanswered hand-ins, and a second person marks a dispute reviewed. No ledger change.
- API: `GET /courier/cash`, `GET /courier/cash/hand-ins`, `POST /courier/cash/hand-ins/:id/answer`, receipt, attention and review routes.
- Migration `20270205100000_cash_hand_in_by_order` (backfills existing hand-ins and shortages, oldest first; fails if they cannot be covered).

### Added (2026-12-24): the customer answers about the recorded cash (T-PAY-CASH-005)

- After a cash delivery the customer sees what the courier recorded and says whether it is right; only the customer can call an extra amount a tip, and no answer means an overpayment. Finance lists the answers that disagree and marks them reviewed. **No ledger change:** releasing a tip from overpayment suspense waits for the accountant.
- Checkout asks, optionally, which note a cash customer will pay with; the courier sees the change to bring. Platform couriers can declare their own change money where Finance sets a maximum (`courier.own_change`, off by default).
- Policy `payments.cash_answer` (72 hours, a development value). API: `POST /orders/:orderId/cash-answer`, `customerPaysWithMinor` and `cashCheck` on orders, `changeNeededMinor` on courier offer and delivery, `/admin/cash-answers`, `/courier/me/own-change`. Migration `20270204100000_customer_cash_answer`.

### Changed (2026-12-25): three money rules (T-PROMO-002, T-SETTLEMENT-007, T-SETTLEMENT-009 part 2)

- Platform promo codes are refused at stores that use their own couriers (`PROMO_CODE_STORE_COURIER`, D-074b). Orders already placed keep their discount.
- Settlement schedules take `payoutWaitDays`; payouts before the date are refused (`PAYOUT_WAITING_PERIOD`). `settlement:aden-schedule` sets 3 days for stores only, and reports when an existing setting lacks it (D-074l).
- New policy `merchant.debt_limit`, no default (D-074): at the limit, store-couriers-only branches take no orders (`STORE_NOT_TAKING_ORDERS`) and store-first branches are delivered by platform couriers. New `…/account` routes for admin and merchant.
- Migration `20270206100000_store_debt_limit` (adds the leg change reason `STORE_DEBT_LIMIT`).

### Added (2026-12-24): order receipt, seller and delivery provider (T-ORDER-014)

- A delivered order has a receipt in Arabic and English for the customer and, on the merchant portal, a printable page for the store: seller, who delivered, items, totals, payment and refunds. It says it is not a tax invoice.
- API: `GET /orders/:orderId/receipt`, `GET /merchant/orders/:orderId/receipt` (409 `RECEIPT_NOT_AVAILABLE`); quotes add `storeName`, `storeNameAr`, `deliveryProvider`; orders add `seller`, `deliveryProvider`.
- Checkout and the order screen show "Sold by" and "Delivered by".
- Migration `20270207100000_order_seller_names`: orders keep the store and merchant names. Orders placed before it get the names current when it runs.

### Changed (2026-12-23): search across stores reads product descriptions (T-CATALOG-006)

- `GET /search` also finds products by their description, alone or together with the name. Matches by name come first; a product found through its description carries it (`description`, otherwise null), and the customer app shows it.
- Migration `20270202100000_search_descriptions` (generated `products.search_details`, index moved to it). It rewrites `products` and locks it meanwhile: about 7 seconds for 100,000 products.

### Added (2026-12-23): Operations remove unsuitable product pictures (T-MERCHANT-010)

- In a branch's product list in the admin console, staff who manage merchants delete a product's picture with a reason, as they already do a logo or cover. It leaves every product that shows it and cannot be used again. The branch is not told.
- API: `POST /admin/stores/:storeId/products/:productId/picture-removal`; the staff product list carries `imageFileId`. No migration.

### Added (2026-12-23): answering a changed order (T-ORDER-013)

- Customer app: an order with a pending change shows what the store cannot supply, the new total and discount, the deadline and what happens without an answer, with "Accept the change" and "Decline and cancel the order". The order list and home card mark such orders; the two amendment notifications are now listed.
- API: `pendingAmendment.onExpiry`; approve and decline take an optional `amendmentId` (409 `AMENDMENT_CHANGED`).
- Fixed: `GET /orders` now reports `ACTION_REQUIRED` for an order with a pending change.

### Added (2026-12-23): "Add your store" (T-MERCHANT-009, D-070, ADR-0049)

- A customer with a verified phone adds a store from the app's account screen; staff review it on the admin console page "Applications" and approve or reject it through the merchant status change. The applicant is told in the app and by push (templates `merchant.application_approved` and `…_rejected`, no reason in the text). The merchant console shows a waiting or refused store on its home page, and offers no branch opening or picture upload while it waits.
- **Behaviour change:** while a merchant is `PENDING_REVIEW`, its owners can no longer invite or remove members or manage couriers, no one (staff included) can open a branch of a pending or rejected merchant, an account whose merchants are all unapproved cannot upload product pictures or store logos and covers, and staff who are members of a merchant cannot accept, reject or withdraw its documents (`MERCHANT_DOCUMENT_SELF_REVIEW`).
- Migration `20270201100000_merchant_applications`.

### Added (2026-12-23): offers and promo codes, screens (T-PROMO-001 slice S2)

- Merchant console: "Offers" of a branch, and the discount on an order by who pays it.
- Admin console: "Promo codes" and "Store offers", the discount on an order, and the suggested refund share per line (a person accepts it; nothing is refunded by itself).
- Customer app: the category buttons of a store page are no longer cut with large text; a promo code at checkout, the discount on the quote and on an order, a store's running offers on its page. The app has no screen to accept a changed order, so none shows its new discount there.
- API: public `GET /stores/:storeId/offers` (names only); order items carry `orderItemId`; a pending amendment carries `proposedDiscountMinor`; the staff list of store offers carries `storeName`.

### Added (2026-12-23): offers and promo codes, server side (T-PROMO-001 slice S1, D-071, ADR-0048)

- Store offers (`/merchant/stores/:storeId/offers`) and platform promo codes (`/admin/promo-codes`), market policy `promotions.limits` (nothing runs until it is set), permissions `promotions.read`, `promotions.manage`, `promotions.approve`, branch capability `offers.manage`.
- Quotes take `promoCode` and, with orders, show the discount and each line's share; merchant and staff order views show it too; the refund view proposes each discounted line's allocation.
- Staff can pause, release and end store offers (`/admin/store-offers`). A code's budget is raised only up to the own-approval amount. A branch holds at most 30 unfinished offers. A code's detail shows uses and amounts per store.
- Migrations `20270129100000_promotions` and `20270129100100_promotion_review`. No screens yet.

### Added (2026-12-23): search across stores and products (T-CATALOG-006, D-070)

- Public `GET /search`: the branches that deliver to the point and match by name or sell a matching product, with up to 3 matching products, in Arabic or English, whatever the spelling form. Same visibility rules as `GET /stores`.
- Customer app: a search field on the home opens search, with recent searches kept on the device only; a product result opens it on the store page.
- Migration `20270131100000_search` (generated `search_text` columns on `stores` and `products`; rewrites both tables).

### Added (2026-12-23): store logo and cover picture (T-MERCHANT-008, D-070)

- Owners and managers set, replace and remove a branch's logo and cover on the branch page (`PATCH /merchant/stores/:storeId`, `logoFileId` / `coverFileId`; upload purposes `STORE_LOGO`, `STORE_COVER`). Store responses, also the public `GET /stores` and `GET /stores/:storeId`, carry `logoUrl` and `coverUrl`.
- Staff with `merchants.manage` see both on the merchant page and take one down with a reason (`POST /admin/stores/:storeId/pictures/:slot/removal`). The file is deleted; nobody is notified yet.
- **Behaviour change:** deleting a file (`DELETE /files/:id`, or a takedown) records it and writes `files.file_deleted`; the worker removes the bytes and retries until storage accepts it. The worker must be running for the bytes to go.
- Customer app: the logo on the store card (the kind's icon without one, while loading or on error); the cover and logo on the store page.
- Migration `20270130100000_store_pictures`.

### Added (2026-12-23): products that need a prescription cannot be ordered (T-CATALOG-005, D-069)

- Products carry `requiresPrescription` (any store type). A merchant may set it; only platform staff (`merchants.manage`) clear it, with a reason. Staff review every product of a branch, also before it opens, and set a missing mark (admin console: merchant page, "Products"; `GET /admin/stores/:storeId/products`, `…/products/:productId/prescription-mark` and `…/prescription-clearance`).
- **Behaviour change:** adding such a product to a cart, quoting or ordering it answers 422 `PRESCRIPTION_REQUIRED`. Orders already placed are unchanged. The customer app says it is not sold in the app.
- Migration `20270127100000_product_prescription`.

### Added (2026-12-23): customer home by kind of store (T-MOBILE-010, D-068)

- `GET /stores` takes `openNow`, `minRating`, `limit` and `cursor`: filtered and paged, open first, then nearest, then id, with `meta.nextCursor`; closed branches carry `opensNext`. Without them the answer is unchanged.
- Customer app: home shows a grid of the kinds at the address, what is open now and the order on its way; a screen per kind with "Open now" and "4 stars and more", paging and pull to refresh.
- **Behaviour change:** in the customer app, Sign out moved from the home bar to the account screen and asks for confirmation.

### Added (2026-12-23): mobile integration journeys and disk-full drill (T-E2E-001)

- `REALTIME_CHANNEL_PREFIX` (default `socket.io`, unchanged in production) names the Redis channels of realtime events, for installations that share one Redis.
- Apps: no uncaught error when the server ends the live connection or the session; after an offline start, Retry also reloads addresses and the cart.
- `pnpm mobile:integration` and `pnpm disk-full:drill` (`docs/testing.md`).
- Apps: work that was waiting when its screen or controller was rebuilt or closed no longer raises an error, writes stale state or leaves the courier's location timer or on-duty service running; a confirmed delivery, a cart change, a delivery code, a review and a cancellation still show.
- Customer app: cancel an order before the store accepts it, without a fee (D-007). When the store accepted in the meantime, the app says so and points to support. No API change.

### Changed (2026-12-23): store types are managed data (T-MERCHANT-007, D-068, ADR-0046)

- Store types replace the RESTAURANT/GROCERY enum; administrators add and switch them per market (`/admin/store-types`, admin page "Store types"). New public `GET /store-types`; stores carry `type`; `kind`, `storeKind` and `type=` are plain codes. New document types `ACTIVITY_LICENCE` and `FOOD_SAFETY`, and an accepted document can be withdrawn.
- **Behaviour change:** a market created from now on offers no store type until one is enabled. A branch opens only when its type is offered and its required documents are accepted.
- Migrations `20270124100000_store_types`, `20270124100100_store_types_table`.

### Security (2026-12-23): second factor for merchant owners (T-AUTH-022, ADR-0047)

- **Behaviour change:** merchant owners must set up TOTP. Until they have, the merchant console shows only the set-up, and owner memberships are refused (403 `MFA_REQUIRED`) from every application. New `MERCHANT_OWNER_MFA_REQUIRED` (default true; must be true when deployed). Managers and staff may turn a factor on and off.
- **Behaviour change:** enrolment and phone or email changes answer 403 `RECENT_AUTH_REQUIRED` without a recent confirmation. The former contact is told.
- Customer and courier apps: an account with a second factor signs in with the authenticator or a recovery code. No enrolment in the apps.
- The holder is told when a second factor is added or turned off (in-app and email, or SMS without one), and in the app when recovery codes are replaced.
- New: `POST /me/mfa/recovery-codes`, `DELETE /me/mfa/totp`, `POST /admin/users/:userId/mfa/reset` (`users.mfa_reset`, super admin). `GET /me` adds `mfaState` and `mfaRequired`.

### Changed (2026-12-23): admin console redesign (T-DESIGN-005)

- New look in both languages. The links across the top are now a sidebar in groups (operations, people and stores, money, prices and rules, platform, administration), or a menu on a small screen. Each person still sees only what their permissions allow.
- The first page counts what waits for staff: deliveries without a courier, handovers waiting for a code, and failed deliveries to resolve. It adds three requests when the page opens.
- Statuses have one set of colours on every page. Red is kept for the step that rejects or stops something, not for every row that offers it.
- The console follows the dashboard's default theme and main colour, like the merchant portal. The Branding page previews the colour that is really used and says that the default teal means Wassel orange.
- Fixed: Arabic dates on statements were shown in the wrong order, policy values had the unit before the number in Arabic, some dates ignored the chosen language, and a city with many overlapping areas made its page several screens wide.

### Changed (2026-12-23): merchant portal redesign (T-DESIGN-004)

- New look in both languages. My branches, Support and Account security are beside the page, or at the bottom on a phone. Each branch on the first page has a button straight to its orders.
- An order opens in a panel at the side of the board, with accept and reject always in reach. New orders are outlined and show the time left.
- The menu comes first and the forms for new products beside it. Stock can be counted on a phone without scrolling sideways.
- The portal follows the dashboard's default theme (light, dark or the device's), which it ignored before, and the dashboard's main colour when that is not the platform default, in a shade that stays readable. The secondary and accent colours no longer appear in the portal.
- Fixed: Arabic dates on statements were shown in the wrong order.
- The web image now needs `packages/design-system`; the Dockerfile copies it.

### Changed (2026-12-23): courier app redesign (T-DESIGN-003)

- New look in light and dark: burgundy with a honey bag, so it is not mistaken for the orange customer app. A bottom bar has Work, My earnings and Account; security, support and signing out moved from the top bar to Account.
- The offer shows the pay first, then distances and cash. Accept and Decline, or the next step of the delivery, stay at the bottom in reach without scrolling. The work screen shows today's pay between jobs, which adds one earnings request at start and after each delivery.
- The app follows the phone's dark setting. It uses the dashboard's accent colour only when that is not the platform default.
- App icon and Android launch screen show the bag. Notifications have their own flat icon, because Android cannot show the new launcher icon there.

### Added (2026-12-23): search in the customer app (T-DESIGN-006)

- Search is a tab of its own, with a shortcut on home, and a store's menu can be searched too, descriptions included. Common Arabic spelling differences do not matter. The tab uses `GET /search` (T-CATALOG-006).

### Changed (2026-12-23): customer app redesign (T-DESIGN-002)

- New look in light and dark, the bag logo (D-073d), Readex Pro, and a bottom bar (Home, Search, Orders, Account). Checkout keeps the total, and that it changed, beside the order button. An order shows its four steps.
- The app follows the phone's dark setting. It uses the dashboard's colour only when that is not the platform default.
- Fixed: an order that was ready showed a raw code (`READY_FINDING_COURIER`, `READY_COURIER_ASSIGNED`) instead of words.
- App icon and Android launch screen of the customer app show the bag.

### Added (2026-12-22): design system (T-DESIGN-001)

- `@dp/design-system`: one token file that generates CSS variables, a Tailwind theme and Dart constants (`package:dp_mobile_core/design.dart`), component styles, icons and a preview page (`docs/design-system.md`). No app uses it yet, so nothing looks different.

### Fixed (2026-12-23): first database start (T-OPS-011)

- The PostgreSQL health check connects over TCP to the application database, so it no longer passes on the temporary server a first start runs for its init scripts. The runbook starts the data services with `up -d --wait` before `migrate`. An existing server recreates the `postgres` container at its next `up -d` (short restart).

### Fixed (2026-12-23): market chains and templates in a country with several markets (T-NOTIFY-007)

- A message now carries the recipient's market when it is known: the merchant's market on invitation emails and invitation codes, otherwise the market of the customer's default address (codes and account notices). That market's SMS chain and templates then apply. It must be an active market of the phone's country; otherwise routing is as before. Registration codes have no market yet and use the country chain.

### Fixed (2026-12-22): consoles report no Content-Security-Policy violation

- Both consoles tell Zod not to compile schemas in the browser. The policy blocked the attempt, and the browser reported a violation on each page of the production build. Browser tests on the VPS now run against the production builds (`E2E_WEB_BUILT`, `docs/testing.md`).

### Added (2026-12-22): delivery address on a map (T-MOBILE-009)

- The tiles value of `maps.providers` takes optional `minZoom`, `maxZoom` and `bounds`; `GET /maps/tiles` returns them (null when not stated). Stored values keep their meaning. The admin Maps page has the fields.
- Customer app: with tiles on, the delivery address can be chosen on a map. Tiles are now cached on the phone when `cacheTtlSeconds` is set (100 MB limit). Deploy the API before the app: the new app shows no map against an older API.

### Added (2026-12-22): self-hosted map tiles (T-MAPS-002, ADR-0045)

- `deploy/maps/build.sh` renders a city into static tiles; the proxy serves them at `https://<FILES_DOMAIN>/map-tiles/<version>/{z}/{x}/{y}.png` without access-log lines (`docs/maps.md`). The proxy has a new read-only mount (`MAP_TILES_DIR`, default `deploy/map-tiles`): recreate it once. `map-tiles` is now reserved on the files domain. Nothing is switched on by default.

### Changed (2026-12-22): SMS first (D-065)

- **Behaviour change:** a phone chain must start with a provider that can send SMS; `PUT /admin/communications/routes` answers 400 `SMS_FIRST_REQUIRED` otherwise. Stored chains keep working.

### Added (2026-12-22): courier pay, incident evidence, message delivery

- **Courier pay additions (T-DELIVERY-012):** an offer shows the rates that could apply (`additions`), and they are fixed with it. **Behaviour change:** a rate added after the offer no longer applies to that delivery. Deliveries and offers from before the migration keep the earlier behaviour.
- A rate for one courier (`scope: COURIER`, reason, second approver); reversal of a whole approved addition that is not yet in the ledger. Nobody proposes or decides pay for themselves (`OWN_PAY_FORBIDDEN`).
- **Incident evidence (T-DELIVERY-014):** couriers and staff attach private photos or PDF to a delivery incident; staff views are audited; a wrong file is superseded and kept. The courier app takes or chooses photos when reporting a failed delivery and on its incident card (D-066, `image_picker`).
- **Message delivery (T-NOTIFY-007, ADR-0026):** signed delivery receipts at `/communications/receipts/{providerId}` for Twilio, Vonage, httpSMS and WhatsApp, WhatsApp authentication templates, and cost as reported by the provider. New optional `COMMUNICATION_RECEIPT_BASE_URL`; without it no receipts are requested or accepted.
- Migrations `20270122100000` to `20270123100000`.

### Added (2026-12-22): account security (T-SEC-007)

- Both consoles and both apps: change the password, see the signed-in devices, end one or all others.
- **Behaviour change:** a wrong current password (password, phone and email change, password step-up) counts toward the sign-in lockout. An attempt is counted before it is verified, so parallel guesses cannot exceed the limit. The answer is 401 `INVALID_CREDENTIALS`; clients must not treat it as a lost session.
- **Behaviour change:** a new password must not contain the platform's name, or the account's phone number, email name or name parts. Existing passwords stay valid.
- `POST /admin/users/:userId/sessions/revoke`: ends all of a user's sessions without suspending them (`users.suspend`, step-up, reason, audited).
- `POST /auth/login` takes an optional `presentRefreshToken` and ends that session; `POST /me/mfa/totp/activate` takes `endOtherSessions`.
- The language cookie is `__Host-dp_lang` and `Secure` over HTTPS. API answers and the files domain send a content security policy that lets nothing run or be framed.

### Added (2026-12-22): encryption key rotation, image publishing, small gaps

- **Key rotation (ASVS V11.2.2, ADR-0044):** stored secrets carry a key id (`v2.`); optional `MFA_ENCRYPTION_PREVIOUS_KEYS`, `COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS`, `PAYOUT_DETAILS_PREVIOUS_KEYS` and `OUTBOX_SEAL_PREVIOUS_SECRETS`; command `keys:rotate`. Migration `20270120110000`. **Releases before this one cannot read `v2` values,** and a server that uses one key for two purposes no longer starts.
- Unreadable stored secrets are logged and counted (`security.secret_unreadable`); saving part of a credential set over an unreadable one is refused (`STORED_CREDENTIALS_UNREADABLE`).
- **Release images workflow** (T-OPS-003): publishes to GHCR on a version tag; it has never run.
- `GET /admin/refund-requests`, `/admin/cash-refunds` and `/admin/payment-cases` page past 200 rows (`cursor`, `limit`, `meta.nextCursor`); payment cases take `sort=queue`.
- A courier applicant is told when Operations decide (event `courier.decided`); the push text says only that there is an update.
- **Behaviour change:** `minimumOrderMinor` on the public store reads is the effective minimum, the platform's where it is higher.

### Added (2026-12-22): further data retention purges (T-OPS-006, D-023)

- **Behaviour change (where purging is allowed):** notification content is erased after 90 days and those notifications are no longer listed; verification message addresses after 90 days; the latest position of an off-duty courier after 1 day; sign-in, account security and profile view audit rows after 2 years. All other audit rows are kept. Production still only counts until approved.
- `purge_audit_logs` is removed; `purge_audit_log_batch` enforces the allow-list, holds, open cases and the 365-day floor. Migrations `20270120100000`–`20270120100500`, four new `retention.*` policies, metrics `retention.runs` and `retention.rows_purged`.

### Added (2026-12-22): order tracking, support tickets and courier applications in the apps, cash-order limits

- **Order tracking (T-MOBILE-004):** `GET /orders/{orderId}/tracking` and the live event `delivery.location_updated` show the customer the courier's rounded position while their order is on the way (policy `delivery.tracking`). The courier app says so.
- **Support tickets (T-SUPPORT-002)** in merchant web and both apps; `GET /courier/deliveries/current` now returns `orderId`.
- **Apply to become a courier (T-MOBILE-008)** in the customer app; new `GET /me/courier-application/cities`.
- **Cash-order limits (T-ORDER-010),** off until set: `customer.cash_value_limit` and `customer.cash_frequency_limit`; new errors `CASH_ORDER_VALUE_LIMIT` and `CASH_ORDER_FREQUENCY_LIMIT` at the quote and at placement.
- **Commands:** `settlement:aden-schedule` (D-037), `monitoring:check`, `load:check`, `load:seed`.
- **Monitoring (T-OPS-002, T-OPS-007):** alert rules, a dashboard and k6 scripts, not started by default; new gauges for unassigned deliveries and open payment and payout cases.

### Fixed (2026-12-22): case gauges that never returned to zero

- `payments.reconciliation.escalated` kept its last value until a restart once its cases were resolved.

### Added (2026-12-22): hold on outgoing provider money (T-PAYMENT-008, ADR-0043)

- **Behaviour change:** refunds and payouts are sent to a provider only while the database is confirmed and nobody holds them. A staging or production database is held until two people confirm it. New permissions `payments.outgoing.hold` / `.release`, admin page `/finance/outgoing-money`, metric `payments.outgoing.held`, migration `20270118100000_outgoing_money_holds`.
- **Behaviour change:** nothing that might be a repeat is sent before the provider was asked. A refund older than the provider's key window, and every provider payout before each send, is looked up first; what the provider already holds is recorded, not sent again; without a definitive answer it is not sent. A payout provider must support the status read. A changed payout destination now cancels only after that answer.

### Added (2026-12-22): refund and payment case screens (T-WEB-016)

- Admin web `/finance/refunds` and `/finance/payment-cases`, and the refunds of an order on its page. New read `GET /admin/orders/{orderId}/refunds`: the refunds and the largest amount a new proposal would accept.
- **API document:** two response classes shared a name, so five operations were documented with the wrong schema. Several schemas are renamed; the responses did not change. `openapi:lint` now refuses duplicate names.

### Security (2026-12-22): review slice (T-SEC-004)

- Removing a role ends the sessions of the applications it opened; refresh and sign-in apply the same rule.
- API responses carry `Cache-Control: no-store` unless a route sets its own.
- The Socket.IO handshake refuses a browser `Origin` outside `CORS_ORIGINS`.
- AES-GCM decryption requires the full authentication tag (API secrets, both consoles' cookies).
- The proxy log holds no query string, `Authorization`, cookie, `Referer` or `Location`.
- Both consoles send a nonce-based `script-src` (with `base-uri`, `form-action`, `frame-ancestors`, `object-src`) and `Cache-Control: no-store`.
- Refused access is logged (`Access refused`, rate-limited) and counted (`security.access_refused`).
- The 10,000 most common passwords of the minimum length are refused (`WEAK_PASSWORD`, unchanged code).
- Production dependency advisories patched except `cron-parser` (ADR-0002). ASVS self-review in `docs/security-review.md`.

### Added (2026-12-22, session 54): store and courier reviews (T-REVIEW-001, ADR-0042)

- Customers rate a delivered order's store and courier with an optional comment, and may edit it for a limited time; earlier versions are kept. Store ratings appear in the customer app from a minimum number of reviews. Merchants with the new `reviews.view` capability read reviews without the customer's identity or the courier rating. Staff (`reviews.read`, `reviews.moderate`) hide or restore a review with a reason, audited. Policy `reviews.rules`; migration `20270116100000`.

### Added (2026-12-22, session 54): merchant courier screens (T-DELIVERY-011)

- Merchant web: nominate couriers, end their employment, see what each delivery owes. Admin web: approve, suspend, and see delivery legs. Customer app: a nominated person accepts or declines there (new courier-nomination routes for the customer app). Courier app: shows who holds the cash.

### Fixed (2026-12-22): processing fee of webhook-applied captures (T-PAYMENT-007)

- The provider fee (P2) of a capture applied without it is now booked from a later report of the same payment, for primary captures and identified unapplied captures; the worker reads the provider status for it (bounded, `FEE_NOT_REPORTED` case afterwards). New case kind `FEE_NOT_REPORTED` (recheckable), adapter capability `reportsFee`, metric `payments.reconciliation.fee_not_reported`, migration `20270114100000_capture_fee_followup`. No posting rule changed. Verified with the fake provider and the Stripe stub only.
- A capture that fails the identity checks no longer records the reported fee.
- The refund backfill no longer posts or refunds a foreign-currency unapplied capture.

### Added (2026-12-22, session 54): merchant couriers, backend (T-DELIVERY-011, ADR-0041)

- Merchants nominate their own couriers; the person accepts and Operations approves. Branches can use only their own couriers or fall back to platform couriers with an unchanged customer total. Cash collected by a merchant's courier is the merchant's, and the platform never pays that courier. Cash orders only (D-056). Policies `merchant.courier_nomination`, `dispatch.store_leg`; migrations `20270111100000`, `20270112100000`.

### Added (2026-12-22, session 54): support tickets and audit log (T-SUPPORT-001, T-WEB-009, ADR-0040)

- Tickets for customers, couriers, merchants and staff with replies, internal notes, assignment, priority and status; admin pages for tickets and the read-only audit log. Policy `support.tickets`; migration `20270110100000`.

### Security (2026-12-22, session 54): step-up sweep (T-SEC-001, T-AUTH-018)

- **Behaviour change:** staff inviting or removing a merchant member, and changes to the `payments.webhooks` policy, need recent authentication.
- An open realtime connection loses store rooms and revoked roles at the 5-minute re-check.
- API and worker close queues and the realtime publisher after the jobs that use them. `ENV_FILE=none` makes a process read no env file.

### Added (2026-12-22, session 54): finance overview and reports (T-SETTLEMENT-005)

- Admin web `/finance/overview` (balances per market with links to the records behind them) and `/finance/reports` (income summary, financial position, account movements, payouts, provider fees and collections) with audited CSV downloads. Read-only, additive API, no migration. Months are UTC, a report covers at most 366 days, and all figures come from development posting rules (D-013).

### Fixed (2026-12-22, session 54)

- Admin web: the language switch stays disabled until the page is ready, so an early click is no longer lost.
- Finance and accounting pages load currency digits with one request instead of one per market (additive `currency`, `currencyExponent` on `GET /admin/policies/subjects/MARKET`); the accounting page shows failed requests.

### Added (2026-12-20, session 52): courier app earnings statements (T-SETTLEMENT-004)

- Courier app: read-only statements list and detail under Earnings (cursor paging, partial payouts, amount still due, masked destination, lines paged with "showing N of M"), Arabic and English. Money uses the statement's `exponent` with exact string arithmetic; unknown payout outcomes read "being confirmed". No API change.

### Added (2026-12-19, session 52): party names and a payout statement filter (R11)

- Additive `partyName` (nullable display name, no contact details) on the admin `StatementDto`, `PayoutDto`, `DestinationDto` and `AdjustmentDto`; optional `statementId` filter on `GET /admin/settlements/payouts`. Merchant and courier views unchanged.

### Changed (2026-12-19, session 52): online postings through the rule registry (T-SETTLEMENT-002 R9)

- Online capture (P1), provider fee (P2) and completion (P3, P8b) are posted through `PostingService` registry rules with the same lines; P3m (merchant courier) and P12 (provider payout) are registered as development rules and not posted yet. The accounting review listing includes them.

### Added (2026-12-19, session 52): finance console and merchant statements (R10)

- Admin web `/finance`: statements and runs, payouts, destinations (masked), collections, adjustments, cases, posting rules, with four-eyes notes, step-up and evidence upload. Merchant web: read-only statements for owners. No API change.

### Added (2026-12-19, session 51): payout provider port and reconciliation (T-SETTLEMENT-004 R7)

- Provider payouts through a `PayoutProvider` port with a fake test adapter (`PAYOUT_PROVIDER=fake-sandbox`, refused in production; `PAYOUT_WEBHOOK_SECRET` required outside development and test), an execute worker, a payout webhook `POST /api/v1/settlements/payout-webhooks/:providerKey` (excluded from OpenAPI, like payment webhooks), a reconciliation job, "not found" with four eyes, returns of bank payouts (D-036) and the payout fee (N14). New admin routes include `/payouts/:payoutId/fee`, `/return/propose`, `/return/approve`, `/return-evidence` and `/cancel-unsent`; file purpose `PAYOUT_EVIDENCE`; migration `20270106100000_settlement_payout_provider`.

### Added (2026-12-19, session 51): ledger adjustments (T-SETTLEMENT-002 R8)

- `/api/v1/admin/ledger/adjustments` (propose, list, read, approve, reject), permissions `ledger.adjustments.propose` and `ledger.adjustments.approve` (Finance), policies `ledger.adjustments` and `settlement.courier_receivable_offset`, file purpose `LEDGER_ADJUSTMENT_EVIDENCE`, migration `20270107100000_ledger_adjustments`. Manual reversals undo adjustments only.

### Added (2026-12-18, session 50): settlement payouts and collections (T-SETTLEMENT-004 R6)

- Payout destinations, manual payouts and collections under `/api/v1/admin/settlements` (16 routes), four eyes and step-up on every mutation, postings N12, N13, N15 (development rules), migration `20270102100000_settlement_payouts`, env `PAYOUT_DETAILS_KEY` and `SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED`. Merchant and courier statement details include payouts (masked destination); `PartyStatementDetailDto` is replaced by `PartyStatementWithPayoutsDto`.

### Added (2026-12-18, session 50): cash refunds (T-PAYMENT-004 S7)

- `POST /admin/orders/:orderId/cash-refund-requests`, `GET /admin/cash-refunds`, `POST /admin/refunds/:refundId/disbursement`, `POST /admin/refund-disbursements/:id/confirm|reject`, `GET /admin/refund-disbursements/:id/evidence`; permission `refunds.disburse`; migration `20270104100000_cash_refund_disbursements`. Refund proposal views include `method`; `attemptId` may be null for cash.

### Added (2026-12-18, session 50): Stripe webhook verification (T-PAYMENT-007)

- Stripe events are verified and processed by the webhook inbox. Stripe credentials take a `webhookSigningSecret` (`whsec_`); new error codes `STRIPE_WEBHOOK_SECRET_INVALID`, `STRIPE_WEBHOOK_SECRET_REQUIRED`, `STRIPE_ACCOUNT_REF_UNSUPPORTED`.

### Fixed (2026-12-18, session 50): schema drift and test stability

- `schema.prisma` now matches the migrations (three refund foreign keys kept); `pnpm --filter @dp/api db:drift` checks it in CI. The realtime Redis adapter waits for pending replies on shutdown. Retention resolves its periods in a fixed number of queries. `pnpm --filter @dp/api db:test:reset` recreates a `*_test` database.

### Added (2026-12-10, session 47): partial availability before accept (T-ORDER-008)

- `POST /merchant/orders/:id/unavailable-items`, `POST /orders/:id/amendment/approve|decline`, order revisions and amendments (migrations `20261215100000_order_revisions`, `20261216100000_order_amendments`), market policy `ordering.amendments` (no defaults, D-027), `confirmedPayableMinor` and `pendingAmendment` on order views, merchant portal action (ADR-0035).

### Added (2026-12-10, session 47): chart of accounts and accounting reports (T-SETTLEMENT-006)

- Admin API trial balance and general-ledger CSV per market and currency (permission `accounting.read`; exports audited) and the Accounting reports console page (ADR-0034). Accounting review package in `docs/accounting-review-package.md`; proposed posting rules are documentation only.

### Added (2026-12-10, session 47): payment provider registry (T-PAYMENT-006)

- Admin API `/admin/payment-providers` (providers, credentials write-only, routes by method and country/market/currency, test connection; permissions `payments.providers.read` / `payments.providers.manage`, step-up on changes) and the Payment providers console page (ADR-0033).
- Migration `20261214100000_payment_provider_registry` (`payment_provider_configs`, `payment_provider_routes`).

### Added (2026-12-09, session 47): failed-job review (T-NOTIFY-006)

- Admin API `GET /admin/failed-jobs`, `GET /admin/failed-jobs/:id`, `POST /admin/failed-jobs/:id/retry` (permission `operations.failed_jobs`) and the Failed jobs console page. Outbox events exhausted in BullMQ are now parked as `FAILED`. New `OUTBOX_MAX_ATTEMPTS` (default 10).

### Added (2026-12-09, session 47): map capability ports (T-MAPS-001)

- Provider-independent ports per map capability with attribution on every result; straight-line and road distances are distinct types (ADR-0032). `MAPS_TEST_ADAPTER_ENABLED` (refused in production). No API change.

### Added (2026-12-09, session 47): payment provider port (T-PAYMENT-002)

- `PaymentProvider` port and a non-production `fake-sandbox` adapter (`PAYMENT_PROVIDER`, refused in production; ADR-0031). No API change.

### Added (2026-12-09, session 47): courier location rate limit (T-DELIVERY-002)

- `POST /courier/me/location` is limited per courier (default 6 reports per 15 s, `COURIER_LOCATION_RATE_LIMIT_PER_15_SECONDS`); excess reports return 429 `RATE_LIMITED` with `Retry-After` and are not stored.

### Added (2026-12-08, session 46a): observability (T-OPS-001)

- Optional OpenTelemetry traces and metrics (`OTEL_*` variables, off by default); logs gain `trace_id`/`span_id` when on. Outbox `headers` carry the trace context. No API contract change.

### Added (2026-12-08, session 46b): courier and customer directories (T-WEB-006)

- Admin API `/admin/directory/couriers` and `/customers` (search, filters, profiles) and the matching console pages (ADR-0030).
- Migration `directory_search_indexes` (adds `pg_trgm`); search terms (`?q=`) are no longer written to request logs.

### Security (2026-12-07, session 45b): cross-tenant authorization (T-SEC-001)

- Another merchant's order now answers 404 `ORDER_NOT_FOUND` (confirm return: `INCIDENT_NOT_FOUND`), not `STORE_NOT_FOUND`.
- A product picture can no longer be deleted by its uploader after they lose `catalog.manage` in the branch.
- Removing a merchant member makes their open sockets leave the store rooms (new outbox event `merchant.member_removed`).

### Added (2026-12-07, session 45a): SMS providers and routing (T-NOTIFY-007)

- Vonage and httpSMS adapters (local stubs only so far); chains by mobile operator and market besides country and default; provider health and latency on the Messaging page; an audited, rate-limited test send.
- New endpoints `POST /admin/communications/operators`, `DELETE …/operators/{id}`, `POST …/test-send`; the overview gains `health`, `operators`, `markets`, and routes gain `marketId`, `operatorId`. Migration `20261212100000_message_route_scopes`.
n### Added (2026-12-07, session 44b): data retention, courier location history (T-OPS-006)

- Courier location pings older than 30 days (policy `retention.courier_location_pings`) are purged nightly by the worker; legal holds block purges; production deletes nothing until `RETENTION_PRODUCTION_PURGE_APPROVED=true`.
- New admin API `/admin/retention`, Data retention page, permissions `retention.read` / `retention.manage`. Migration `20261211100000_retention`.

### Added (2026-12-06, session 44): transactional email (T-NOTIFY-004)

- SMTP email through the provider registry and the worker: verification and recovery codes, merchant and staff invitations, and notices after a password or email change. Arabic and English, with the branded names.
- New optional settings `SMTP_URL`, `EMAIL_FROM`, `MERCHANT_WEB_URL`, `ADMIN_WEB_URL`; new adapter `smtp` on the Messaging page; Mailpit in `compose.yaml`. No API or database change.

### Added (2026-12-06, session 44d): scheduled policy changes (T-CONFIG-004)

- Financial policies (`payment.methods`, `order.minimum`, `courier.cash_limit`, `courier.cash_remittance`) accept `effectiveFrom`; pending changes can be cancelled. Resolved on read by the database clock. Migration `20261210130000_policy_scheduling`.
- API: `schedulable` in the catalogue, `upcoming` in the scope view, `status`/`effectiveFrom`/`cancelsRevision` in history, new cancel endpoint. The Policies page shows, schedules and cancels them (ar/en). "Restore" now appears on replaced revisions only.

### Added (2026-12-06, session 44a): reassignment after pickup (T-DELIVERY-007, T-WEB-007)

- `POST /admin/deliveries/:id/reassign` and `GET /admin/deliveries/:id/custody-transfers`; append-only custody records; assignments can end as `TRANSFERRED`.
- Incident resolution `DELIVERED_LATER_BY_SUPPORT` completes the order with the cash the courier kept.
- Incident rows carry `expectedCashMinor`, `currency`, `currencyExponent`; the staff order view carries `delivery.assignmentId`.
- Admin console: change the courier from the order page; "Delivered later" on the Deliveries page.
- Migrations `20261210100000_custody_transfer_enums`, `20261210100100_delivery_custody_transfers`.

### Changed (2026-12-06, session 43): courier cash exposure breakdown (T-WEB-015)

- One shared exposure calculation (`CashExposureService`) now serves both assignment and the Finance page, so they cannot disagree.
- The courier cash view adds the market default limit, the courier override and the remaining headroom; the admin Courier cash page shows them.

### Added (2026-12-06, session 42): courier pay additions (T-DELIVERY-012, first slice)

- Finance-entered, versioned rates for waiting time at the branch, failed delivery and return trip (`courier_addition_rules`); calculated additions at pickup and at incident resolution (`courier_pay_additions`).
- Manual courier bonuses and adjustments, proposed by one person and decided by another. Permissions `courier.pay.read` and `courier.pay.manage`.
- Courier earnings now list approved additions (`additionsMinor`, `additions`). Admin page **Courier pay additions**. Migration `20261209100000`. Nothing is posted to the ledger yet.

### Added (2026-12-06, session 41): zone-to-zone delivery fees and minimum order (T-PRICING-005, first part)

- Delivery fee rules from the branch's zone to the customer's zone (`ZONE_PAIR`, `originAreaId`).
- Policy `order.minimum` (market, city, delivery zone); the higher of it and the branch minimum applies.
- Admin **Delivery fees** page. Migrations `20261208100000` and `20261208100100`.

### Added (2026-12-06, session 40): manual compensation for failed deliveries (T-DELIVERY-014, first slice)

- Finance proposes an amount for the courier or the branch of a resolved incident; a different person approves or rejects. Nothing is paid or posted. Admin **Compensation** page and `GET /admin/compensation-candidates`. Permissions `compensation.read`, `compensation.manage`. Migration `20261207100200`.

### Added (2026-12-06, session 39): commission by business category and promotions (T-PRICING-004)

- Commission rules by business category (restaurant, grocery) and temporary promotional rates with an end date.
- Admin **Commission** page: the rate that applies to a branch and why, all versions, new rates, ending them.
- API: `storeKind`, `promotional`, `validUntil` on commission rules; `GET /admin/pricing/scopes` and `/admin/pricing/commission-effective`. Migrations `20261207100000` and `20261207100100`.

### Added (2026-12-06, session 38): no-show review (T-ORDER-009, D-021)

- A customer with 2 confirmed customer-caused failed deliveries in 30 days (policy `customer.no_show_review`) cannot place new cash orders (422 `CASH_ORDER_REVIEW_REQUIRED`) until Operations lift the block. New routes under `/admin/customers/:id/cash-block`, permission `customers.cash_block.lift`, migration `cash_block_lifts`.

### Added (2026-12-06, session 38): payment methods per market (T-CONFIG-003, first part)

- Policy `payment.methods`: Finance can switch cash on delivery off per platform, country or market. Quotes and order confirmation then return `PAYMENT_METHOD_UNAVAILABLE`, and market readiness reports it.

### Added (2026-12-05, session 37): more policy scopes (T-CONFIG-005)

- Policies can be overridden per country, region, delivery area and merchant where the policy declares it (ADR-0028). The admin Policies page compares default, inherited, own and effective values. Migrations `policy_scope_values` and `policy_scope_subjects`.

### Changed (2026-12-05, session 36): step-up authentication (T-AUTH-018, T-AUTH-020)

- Sensitive actions answer 403 `RECENT_AUTH_REQUIRED` unless identity was proved within `STEP_UP_MAX_AGE_MINUTES`; new `POST /auth/step-up`; migration `session_recent_auth`.
- Adding or changing messaging providers and routes (`/admin/communications`) also needs step-up.

### Changed (2026-12-05, session 35): verification code sending (T-NOTIFY-007, first slice)

- Codes go through a provider chain with one code across fallbacks, and each handover is recorded. A failed or unanswered send is no longer retried by the queue with a new code; the user asks again.
- Migrations `communication_providers` and `communication_guards`.
- Admin API `/admin/communications` and Messaging page (permission `communications.manage`), a Twilio SMS adapter (tested against a local stub only), and the optional setting `COMMUNICATION_CREDENTIALS_KEY`.
- Market readiness now needs an SMS chain that reaches the country.

### Added (2026-12-05, session 34): map providers (T-GEO-010)

- Policy `maps.providers` (a provider per map capability, per platform or market), permission `maps.manage` (SUPER_ADMIN), `GET /maps/tiles` (public), `GET /admin/maps/providers`, and an admin Maps page. Every capability is off until chosen.

### Added (2026-12-05, session 33): merchant verification documents (T-MERCHANT-005)

- Merchant owners and Operations upload verification documents to private storage; Operations review each one once, with a reason. Routes under `/merchant/merchants/:id/documents` and `/admin/merchants/:id/documents`.
- New file purpose `MERCHANT_DOCUMENT` and merchant capability `documents.manage` (OWNER).
- Migrations `merchant_document_purpose` and `merchant_documents`.
- Console screens (T-MERCHANT-006): owners upload and view documents in the merchant portal; Operations also review them on the merchant page of the admin console.

### Added (2026-12-05, session 32): languages per market (T-GEO-009)

- Operations choose each market's app languages (Arabic, English or both) and its default in the admin console. Existing markets offer both, Arabic by default.
- The customer app uses the phone's language when the delivery address's market offers it, otherwise the market's default. Sign-in without an address, the courier app and the web consoles are unchanged.
- Migration `market_languages`.

### Added (2026-12-05, session 31): backups and restore (T-OPS-004)

- Optional deployment files for database point-in-time backups and encrypted off-site copies of uploaded files and settings, with a health check, a restore runbook and a local drill. Not yet used with a real off-site store.

### Added (2026-12-04, session 30): typed delivery addresses (T-GEO-009, part B)

- The customer app asks for the fields of the country at the pin. In Yemen, governorate, city and district are required; street, building, floor, apartment and landmark are optional.
- Couriers see these fields in front of the description. Saved addresses are unchanged until their place is edited.
- **Breaking:** an older app build cannot save a new Yemeni address (422 `ADDRESS_FIELDS_REQUIRED`).
- Migration `address_fields`; `GET /address-rules/:country`.

### Added (2026-12-04, session 30): phone numbers of any country (T-GEO-009, part A)

- The mobile apps let you choose the country of a phone number (Yemen to start with).
- The API accepts an optional `phoneCountry` with every phone number and lists the choices at `GET /phone-countries`.

### Changed (2026-12-04, session 30): the delivery address decides the market (T-GEO-012)

- An address keeps its service region. Where several regions serve a pin, saving it needs a choice (`marketId`; 409 `MARKET_AMBIGUOUS`).
- A store of another region can no longer be quoted or ordered for that address, even if its coverage includes the pin (`ADDRESS_MARKET_MISMATCH`).
- The customer app asks for the region when needed, and asks before an address change leaves the cart undeliverable.
- Migration `address_market`: existing addresses are bound only where exactly one region serves them.

### Changed (2026-12-02, session 29): each branch has its own delivery coverage (T-GEO-008)

- Operations choose where each branch delivers on the merchant page of the admin console: the whole city except some areas, or only selected areas, optionally within a maximum distance. Each change needs a reason and is kept in the audit log.
- Customers only see, and can only order from, branches that deliver to their address.
- A new branch serves nobody until its coverage is set, and its merchant cannot open it before then. Existing branches keep serving their whole city.
- Orders already placed are not affected by a later coverage change.

### Added (2026-11-30, session 29): product pictures (T-CATALOG-003)

- Merchants can upload a picture for each product in the merchant portal, and remove it. Customers see it on the menu in the app.
- Every uploaded image (product pictures and branding logos) is stored without hidden details such as the location where a photo was taken. The photo's orientation is kept.
- Images larger than 8192 pixels on a side are refused.

### Changed (2026-11-30, session 29): the consoles and apps show the Wassel branding (T-BRAND-002, T-BRAND-003)

- The admin console and the merchant portal take their names, logo, favicon and colours from the platform branding. Arabic: "إدارة وصّل" and "وصّل للتجار"; English: "Wassel Admin" and "Wassel Merchant". A change made on the Branding page shows within about a minute.
- When the API cannot be reached, a console keeps the last branding it saw, or the built-in Wassel identity, and its pages still open.
- The customer and courier apps show the branded names and colours, keep the last branding on the device, and start offline with it (the Wassel identity on first launch).
- The launcher names are now Wassel and Wassel Courier, in Arabic and English. Application IDs, icons and launch screens are unchanged until the owner confirms them.

### Fixed (2026-11-29, session 28): file uploads failed on small disks (T-STORAGE-001)

- SeaweedFS now uses 256 MB volumes. With 1 GB volumes, a small disk had room for one bucket only, and branding uploads failed.

### Added (2026-11-29, session 28): Wassel branding (T-BRAND-001)

- **Admin console, Branding** (super administrators): the Wassel names in Arabic and English (platform and each app), description, colours, theme, logos for light and dark backgrounds and the favicon (uploaded and checked), support contact, website, legal and social links, and the company name. A live preview, a reason for every change, and the change history.
- **Public branding for every app and page:** `GET /branding` returns only what may be shown, with logo addresses, and changes as soon as branding is saved. A market can have its own text.
- **Not yet:** the apps and portals still show their built-in names; reading the branding there is the next task (T-BRAND-002, T-BRAND-003).

### Added (2026-11-29, session 28): file storage on SeaweedFS (T-STORAGE-001, ADR-0022)

- **File storage:** files are kept in S3-compatible storage (SeaweedFS, the owner's choice). Uploads go straight to storage, and the platform then checks each file before anyone can use it: its real type (from the file itself, not its name), its size, and a fingerprint. Wrong or disguised files are refused and removed.
- **Public files** (branding images) have a permanent address anyone can read. **Private files** (courier documents) are reachable only through short-lived links, by their owner and Operations; Operations' access is logged.
- **Housekeeping:** unfinished uploads are cleaned up automatically, and administrators can see whether storage is reachable.
- **Deployment:** storage runs on the data side of the deployment, at `files.<domain>` behind the proxy.

### Added (2026-11-29, session 28): VPS deployment (T-OPS-010, ADR-0021)

- **Production build of the admin console and merchant portal.** They no longer depend on the development server: each runs as a small Node server (srvx) in its own image.
- **Deployment files (`deploy/`):** one VPS (topology A) or applications and data on two VPS (topology B), behind Caddy with automatic HTTPS. The database and Redis are never public. Each service gets only its own secrets, and migrations run as a separate step. The runbook is `docs/runbooks/deploy-vps.md`.
- **Fixed:** behind a proxy, the API now sees the real client address for console users too. Before, every console user would have shared one rate-limit budget.
- **Decision recorded:** file storage uses SeaweedFS instead of MinIO (owner's choice; MinIO's open-source server is archived).

### Changed (2026-11-29, session 28): market and country activation is SUPER_ADMIN only (T-GEO-011)

- Only a super administrator can activate or deactivate a country or an operating market, and must give a reason, kept in the audit log. Operations still manage geography and the market's other settings.
- Activation also needs a configured verification code provider, besides the country, cash limit, pricing and courier pay checks.
- Deactivating a market stops new business there; orders already placed can still be completed.
- Admin console: the activate and deactivate buttons appear only for super administrators, who are asked for the reason.

### Changed (2026-11-29, session 28): delivery PIN per the owner's updated D-025 (T-DELIVERY-013)

- **Six-digit codes** (were four), valid **30 minutes** by default (were 120), at most **3 codes** per courier assignment by default (new; `409 PIN_ISSUE_LIMIT` after that, support then confirms). The courier app takes 6 digits; the customer app stops offering a new code at the limit.
- **Higher-risk cash rules per market** (new policy "PIN for higher-risk cash deliveries", all off by default): every cash order, customers not yet established, or customers with recent failed deliveries they caused. The cash threshold still works.
- **Admin Policies page:** on/off settings.
- **Also recorded:** the owner's session-28 decisions (`docs/open-decisions.md`), a gap analysis (`docs/gap-analysis.md`) and the new tasks.

### Added (2026-11-29, session 27): merchant invitations for existing accounts (T-AUTH-019, ADR-0020)

- **Invitation page, "I already have an account":** someone invited with an email that already has an account (a customer, a courier, staff, a member of another merchant) enters that account's password, then the 6-digit code sent to the invited email, and becomes a member. No second account is made; they then sign in to the portal as usual. The new-account form switches there by itself when the email has an account. API: `POST /merchant-invitations/existing-account/code`, `POST /merchant-invitations/existing-account/accept`.
- **Safer acceptance on every path:** an invitation is refused at acceptance when the merchant is suspended or rejected, a branch in its scope closed or moved, or the person who sent it may no longer invite. Wrong passwords on the invitation page count toward the normal sign-in lockout.
- **Changed:** a signed-in member accepting another merchant's invitation needs a verified email (`EMAIL_NOT_VERIFIED` otherwise); the portal links to the invitation page, where the emailed code verifies it.
- **Not yet in production:** the code is sent by email, and no email provider is chosen yet (development provider only).

### Added (2026-11-29, session 26): support order tools (T-ORDER-005, T-WEB-003, ADR-0019)

- **Order monitor (admin console, Orders):** newest first, filter by status, find an order by its reference (`#44CD3D`) or the customer phone. The list shows no customer contact; opening an order shows it, with items, payment, delivery and history, and is recorded in the audit log. API: `GET /admin/orders`, `GET /admin/orders/:id`.
- **Staff cancellation before pickup** (`POST /admin/orders/:id/cancel`): Support and Operations can cancel a cash order also after the store accepted it, with a reason and a note. In one step the delivery is cancelled (open offers withdrawn, a courier holding it released and notified, a delivery code voided), the goods go back on sale or are removed from stock (an explicit choice once prepared), and the cash to collect is voided. After pickup it is refused; that is a failed delivery.
- **D-007 record:** each staff cancellation is stored with the previous state, the stock and payment outcome, the delivery and courier at that moment, the responsible party (undetermined unless set) and a "compensation to review" flag (no amounts; no policy is approved).
- **New permissions:** `orders.read` (Operations, Finance, Support) and `orders.cancel` (Operations, Support).
- **Courier app:** a `DELIVERY_CANCELLED` notification when the order a courier holds is cancelled.
- **Not yet:** online-paid orders are refused until refunds exist.

### Added (2026-11-28, session 25): courier app notifications

- **Courier app:** a bell with the unread count on the work screen and a notifications list. Opening one marks it read and returns to the work screen; "mark all as read" clears the count. The list and the delivery refresh live when a notification for the courier app arrives.
- **New notification:** `DELIVERY_HANDOVER_CONFIRMED` tells the courier that support confirmed a PIN handover, so the code field goes away at once. Support's confirmation writes the `delivery.handover_confirmed` outbox event.

### Added (2026-11-28, session 25): delivery confirmation PIN (T-DELIVERY-009, ADR-0018)

- **Customer code:** for deliveries that need it, the customer app shows a 4-digit code on the order screen when the customer asks (`POST /orders/:id/delivery-pin`). The code is returned once and stored only as a hash. Asking again gives a new code and the old one stops working. `GET /orders/:id/delivery-pin` shows the state, never the code.
- **Courier:** `delivered` takes `pin`. The current delivery shows `pinRequired` and `handover` (state and attempts left), never the code. Wrong codes count toward a limit (5 by default) even though the request fails, and the limit locks the code. A correct code confirms the handover together with the cash; the cash is still checked on its own.
- **Support fallback:** the admin Deliveries page lists handovers waiting for a code, locked first (`GET /admin/deliveries/handover-pending`). Support confirms one after verifying the customer another way (`POST /admin/deliveries/:id/handover-confirmation`, with a reason, audited). The courier then records the cash without a code.
- **When:** online-paid deliveries always; cash deliveries at or above the market's new `delivery.pin_cash_threshold` policy. That policy has no value by default, so **nothing changes until Operations sets one**. Limits are in the new `delivery.pin` policy (5 attempts, 120 minutes; development values). Decided once when the delivery is created.
- **Logs:** `*.pin` is redacted.

### Added (2026-11-28, session 24): courier cash reconciliation (T-SETTLEMENT-003, ADR-0017)

- **Close a courier's cash:** Finance enters what it counted. Anything missing is recorded as a shortage with a reason and held for review, never as courier debt.
- **Four-eyes review:** a shortage (courier handed in less, or customer paid less) is settled only when a second person approves the first person's proposal: the courier is responsible, or it is written off. Both steps are audited and recorded in the books.
- **Cash reconciliation page:** each courier's cash next to the books, unsettled shortages, the age of the oldest cash and an overdue flag. Overdue follows the new `courier.cash_remittance` policy (24 h by default). A daily job records each courier's position per local day; it only flags.
- **Changed behaviour:**
  - an unsettled remittance shortage still counts toward the courier's cash limit;
  - `cash_discrepancies` rows now carry the courier, the market and the currency.

### Added (2026-11-27, session 24): cash in the books (T-PAY-CASH-003)

- **Ledger postings:** every delivered cash order is recorded in the books in the same transaction: the cash the courier kept, what the merchant is owed, commission, delivery fee, cash rounding, and any shortage or overpayment held for review. The courier pay is recorded as owed at delivery, and a cash handover moves the cash from the courier to the platform. Each is recorded exactly once.
- **Development rules only:** not reviewed by an accountant; not for real money (D-013). A delivery the rules do not cover (merchant couriers, service fees, taxes) is refused with `CASH_POSTING_UNSUPPORTED` rather than recorded wrongly.

### Added (2026-11-27, session 24): courier pay (T-DELIVERY-010, ADR-0016)

- **Courier pay rules:** Finance sets the pay per delivery for a delivery zone, a city or the whole market, either fixed or a base plus an amount per km, on the new admin **Courier pay** page (`/admin/courier-payout-rules`). Rules are versioned, never edited, and audited.
- **Offers show the pay** (`payoutMinor` on `/courier/offers/current` and `/courier/deliveries/current`). The pay shown is the pay accepted; later rule changes never alter it.
- **Courier app:** the pay on the offer and the delivery cards, and a **My earnings** screen (`GET /courier/earnings?since=`).
- **Changed behaviour:** a delivery with no applicable pay rule is not offered; it is escalated to Operations (`PAYOUT_NOT_CONFIGURED`), and manual assignment is refused until Finance adds a rule. Activating a market also requires a market-wide pay rule.

### Added (2026-11-27, session 24): admin console in Arabic (T-WEB-010)

- **Admin console:** Arabic and right to left by default, with an English switch, like the merchant portal. Every screen, status and error is translated, including the business policies. Reasons saved to shared history (restores, suspensions) stay in English.

### Added (2026-11-27, session 24): merchant portal in Arabic (T-WEB-012)

- **Merchant portal:** Arabic and right to left by default; English from a switch in the header (and on the sign-in pages), remembered in the browser. Every screen, message and error is translated. Amounts, emails and codes stay left to right, and numbers typed with Arabic digits are accepted.

### Added (2026-11-27, session 24): in-app notifications (T-NOTIFY-001)

- **API:** `GET /me/notifications` (newest first, paged, with the unread count), `GET /me/notifications/unread-count`, `POST /me/notifications/:id/read` and `POST /me/notifications/read-all`. Each app of an account sees only its own notifications.
- **Worker:** customers are notified when their order is accepted, rejected, expired, cancelled (not by themselves), on the way, delivered or not delivered; couriers when Operations assigns them a delivery. Each notification is recorded once, then announced live as `notification.created`.
- **Database:** new `notifications` table (migration `notifications`). Only the read time can change.

### Added (2026-11-27, session 24): live updates (T-RT-001, T-RT-002)

- **API:** a Socket.IO gateway at `/api/v1/socket` (Redis adapter). Mobile apps connect with their access token, web apps with a single-use ticket from the new `POST /api/v1/realtime/tickets`. The server picks the rooms; a revoked session or a suspended account is disconnected.
- **Worker:** order and delivery events from the outbox become `order.created`, `order.status_changed`, `delivery.offer_created`, `delivery.assigned` and `delivery.status_changed`. Payloads carry ids and statuses only; clients refetch over REST.
- **Merchant portal:** the order board updates live, shows Live / Connecting / Offline, and plays a chime for a new order (can be switched off). New optional setting `API_PUBLIC_URL` for when the browser reaches the API at a different address than the server.
- **Courier app:** a new offer or a change to the delivery shows at once; polling drops to every 15 s while live.
- **Customer app:** the order screen and my orders follow status changes live.
- **Changed:** the `delivery.assigned` outbox event now carries `orderId`.

### Added (2026-11-27, session 23): courier on duty in the background (T-MOBILE-007)

- **Courier app:** while online, an ongoing "on duty" notification keeps location sharing and offer checks running with the screen off or another app in front (Android foreground service; iOS background location, configured). A new offer rings with the store and the cash.
- **Build:** the courier app compiles against Android API 37 (needed by the notifications plugin). targetSdk is unchanged.

### Added (2026-11-27, session 22): courier offers and the delivery flow (T-MOBILE-006)

- **Courier app:** offers (accept or decline with a countdown) and the delivery steps (arrived, picked up, departed, delivered with cash). Couriers can also give a delivery back before pickup, report a problem after pickup, call the customer and open the maps app. Actions are safe to retry after a lost connection.
- **API:** `currencyExponent` on `GET /courier/offers/current` and `GET /courier/deliveries/current`.
- **First order delivered end to end on a phone:** customer app, merchant portal and courier app against the local API.

### Added (2026-11-27, session 21): courier sign-in and availability (T-MOBILE-005)

- **Courier app:** sign-in, password reset, sign-out, and a work screen with status and vehicle. Going online takes a location fix first; while online the app shares the position every 15 s in the foreground.
- **`demo:courier`** (development only): makes an existing phone-verified account an approved courier in Aden.

### Fixed (2026-11-27, session 21)

- **OpenAPI:** nullable enums now list `null` among their values. Without it, strict clients refused valid responses, for example the Dart client on `flag: null` for every accepted courier position.

### Added (2026-11-27, session 20): customer browse, cart and cash checkout (T-MOBILE-003)

- **Customer app:**
  - delivery address from the device location, stores for that address, the store menu with options, the cart, checkout on the server quote with cash on delivery, the order screen and my orders;
  - customers can browse before confirming their phone; checkout asks for confirmation (owner decision).
- **`pnpm --filter @dp/api demo:store`:** a development demo restaurant in the Aden market for trying the app.

### Fixed (2026-11-27, session 20)

- **OpenAPI:** the address fields `courierNotes`, `contactName` and `contactPhone` are typed as nullable strings. They were untyped objects, so the Dart client decoded them as maps.
- **Android builds:** Gradle memory capped at 3 GB; Kotlin incremental compilation off (cross-drive pub cache on Windows).

### Added (2026-11-26, session 19): customer app sign-in shell (T-MOBILE-002)

- **Customer app:** sign-in, registration, phone verification, password reset by SMS code and sign-out, in Arabic (right to left) with English. Routing waits on the session and a verified phone.
- **CI:** an `android` job builds debug APKs of both apps.
- **`package:dp_mobile_core/testing.dart`:** the scripted API for app tests.
- **Android builds:**
  - debug builds allow plain HTTP to the local API (debug manifest only);
  - the Gradle wrapper uses the `-bin` distribution pinned by SHA-256;
  - the CI Android job frees runner disk space and builds arm64 only.

### Added (2026-11-26, session 18): mobile foundation (T-MOBILE-001, T-FOUND-018)

- **Flutter apps:** `apps/customer-mobile` and `apps/courier-mobile` (Android and iOS shells) in a Dart pub workspace.
- **`packages/api-client-dart`:** the generated Dart API client.
- **`packages/mobile-core`:**
  - secure token storage;
  - single-flight refresh;
  - request IDs;
  - typed failures.
- **Root scripts:** `pnpm mobile:get`, `mobile:generate`, `mobile:format:check`, `mobile:analyze`, `mobile:test`.
- **CI:** a `mobile` job.

### Fixed (2026-11-26, session 18)

- **OpenAPI:** the `subjectId` query parameter of the admin policy routes now declares `type: string`. It had no schema type, so Dart client generation skipped those operations.

### Added (2026-11-26, session 17) — country and region hierarchy (D-004)

- `/admin/geo/countries` (ISO reference data, seeded inactive: YE, SA, AE, OM, QA, KW, BH) and `/admin/geo/countries/:code/regions`, `/admin/geo/regions/:id`; admin Geography page manages them.
- Currencies AED, OMR (3 decimals), QAR, KWD (3), BHD (3).
- **Aden development seed:** `pnpm db:seed` prepares the Aden market (YER) with marked fixture pricing and cash limit, the Aden city and a development zone (development and test only).

### Changed (2026-11-26, session 17)

- **Breaking (admin API):** creating a market requires `countryCode` and always creates it inactive; creating a city requires `regionId` in the market's country. Older markets and cities must be given a country or region by their next edit.
- Activation is top-down: a region needs an active country, a city an active region, a market an active country.
- **Market activation readiness (D-004):** a market becomes ACTIVE only with a courier cash limit and current default delivery-fee and commission rules (409 `MARKET_NOT_READY`); `GET /admin/geo/markets/:id/readiness` lists what is missing.

### Changed (2026-11-26, session 16) — market isolation (DC-003)

- **Breaking (no client yet):** `GET /stores` lists the branches of one market only and returns **409 `MARKET_AMBIGUOUS`** where markets overlap unless `?marketId` is given. Branches of inactive markets and branches that cannot deliver (merchant-courier modes) are no longer listed.
- **Added:** public `GET /coverage?lat&lng` (markets delivering to a point); service areas report `crossMarketOverlaps`, shown as a warning on the admin Geography page.

### Added (2026-11-26, session 15)

- **Business policies (DC-001, ADR-0012):** `/admin/policies` (catalogue, scoped views, changes with reason and revision, history) backed by the append-only `policy_revisions` table; admin-web **Policies** page.
- **Courier cash (D-012):** `courier.cash_limit` policy (market default, courier override); `/admin/couriers/:id/cash` and handovers recorded by Finance (`courier_cash_handovers`); admin-web **Courier cash** page.
- **Dispatch (D-008):** default maximum radius 8 km; preparation-aware start with a 10-minute lead time; an order marked ready early starts the search at once (`delivery.dispatch_due`).
- **Permissions:** `policies.read`, `policies.operations.manage`, `policies.finance.manage`, `courier_cash.read`, `courier_cash.record`.

### Changed (2026-11-26, session 15)

- **Sessions are scoped to their application (DC-002):** a customer-app session no longer gets courier permissions because the account is a courier (and the reverse); `GET /me` returns the session's permissions.
- **Cash orders need a configured courier cash limit (D-012):** a market without one refuses cash quotes (`PAYMENT_METHOD_UNAVAILABLE`); if the limit is removed later, its cash deliveries are not offered or assigned (`CASH_LIMIT_NOT_CONFIGURED`) and escalate to Operations.
- **D-021:** customers are established after 5 completed orders (was: nobody); the limit is per market.
- **Invitations** are valid 24 hours by default (was 72).
- **Removed environment variables** (now policies): `DISPATCH_RADII_METERS`, `DISPATCH_MAX_RADIUS_METERS`, `DISPATCH_OFFER_TTL_SECONDS`, `DISPATCH_LOCATION_MAX_AGE_SECONDS`, `DISPATCH_ESCALATE_AFTER_OFFERS`, `DISPATCH_ESCALATE_AFTER_MINUTES`, `COURIER_ARRIVAL_ESTIMATE_MINUTES`, `COURIER_CASH_EXPOSURE_LIMIT_MINOR`, `CASH_ACTIVE_ORDERS_NEW`, `CASH_ACTIVE_ORDERS_ESTABLISHED`, `CASH_ESTABLISHED_MIN_COMPLETED_ORDERS`, `ORDER_ACCEPT_TIMEOUT_MINUTES`, `ORDER_ACCEPT_REMINDER_MINUTES`, `QUOTE_TTL_MINUTES`, `MERCHANT_INVITATION_TTL_HOURS`, `DELIVERY_UNREACHABLE_MIN_CONTACT_ATTEMPTS`, `DELIVERY_UNREACHABLE_WAIT_MINUTES`.

### Added (2026-11-26, session 14)

- **admin-web:** Couriers screen (applications and decisions) and Deliveries screen (deliveries nobody accepted with manual assignment, failed deliveries with resolution).
- **merchant-web:** order cards show the courier's progress; a "With the courier" column; "Goods returned" after a failed delivery.
- **API:** `GET /admin/deliveries/:id/assignable-couriers`; `storeName` on escalated deliveries and incidents; `deliveryIncident` on merchant order views.

### Changed (2026-11-26, session 14)

- Confirming a return twice keeps the first confirmation (time and person) instead of overwriting it.

### Added (2026-11-26, session 13, Phase 6)

- **Couriers:** `/me/courier-application`, `/courier/me` (availability, location), Operations `/admin/couriers` (approve, reject, suspend, reinstate).
- **Dispatch:** deliveries created when the store accepts; sequential offers (`/courier/offers/current`, accept, decline); worker queue `delivery-dispatch` and a 30 s sweep.
- **Courier actions:** `/courier/deliveries/current` and arrived / picked-up / departed / delivered (cash collection, discrepancies) / failed / release.
- **Incidents and escalation:** `/admin/delivery-incidents`, `/admin/deliveries/escalated`, `/admin/deliveries/:id/assign` (manual assignment), `/merchant/orders/:id/confirm-return`.
- **Quotes:** branches using merchant couriers refuse quotes with `DELIVERY_UNAVAILABLE` until merchant couriers exist.
- **Orders:** customer and merchant order views carry `deliveryStatus` (and `courierAssigned`); orders complete on delivery and fail after a resolved incident.
- **Permissions:** `couriers.manage`, `deliveries.manage`, `courier.work`.
- **Configuration:** D-008 `DISPATCH_*` (offer TTL 45 s, radii 3000,5000 m, location age 120 s, escalation 5 offers / 5 min, sweep 30 s), D-009 `DELIVERY_UNREACHABLE_*` (2 attempts, 10 min); unset until approved: `DISPATCH_MAX_RADIUS_METERS`, `COURIER_ARRIVAL_ESTIMATE_MINUTES`, `COURIER_CASH_EXPOSURE_LIMIT_MINOR`.

### Added (2026-11-25, session 13)

- **merchant-web order board:** Orders tab per branch with countdown, accept / start preparing / mark ready, reject with a reason, order details; refreshes every 5 s.
- **API:** `GET /merchant/orders/:orderId`; merchant order list and detail carry `secondsToAccept` (server clock); `itemCount` now counts units.

### Added (2026-11-25, session 12, Phase 4)

- **Money rules (D-003a):** `Money` value object, rates, allocation and cash rounding.
- **Pricing rules (D-011):** `/admin/pricing/*` for versioned delivery-fee and commission rules (new permission `pricing.manage`: FINANCE, SUPER_ADMIN).
- **Public browse:** `GET /stores`, `/stores/:id`, `/categories`, `/stores/:id/products`, `/products/:id`.
- **Cart and quotes:** `/cart`, `/cart/items`, `POST /checkout/quote`, `GET /checkout/quotes/:id` (new customer permission `orders.own`). Cash only until D-018a.
- **Orders:** `POST /orders` (Idempotency-Key), `GET /orders`, `/orders/:id`, `/orders/:id/status-history`, `POST /orders/:id/cancel`; merchant `GET /merchant/orders` and `POST /merchant/orders/:id/accept|reject|start-preparing|ready`.
- **Worker:** acceptance-deadline jobs (queue `order-deadlines`) and a 30 s recovery sweep.
- **Configuration:** `QUOTE_TTL_MINUTES` (5), `ORDER_ACCEPT_REMINDER_MINUTES` (3), `ORDER_ACCEPT_TIMEOUT_MINUTES` (8), `ORDER_SWEEP_INTERVAL_SECONDS` (30), `CASH_ACTIVE_ORDERS_NEW` (1), `CASH_ACTIVE_ORDERS_ESTABLISHED` (2), `CASH_ESTABLISHED_MIN_COMPLETED_ORDERS` (unset: not approved, D-021 detail).
- **Database:** migrations `pricing_rules`, `cart_quotes`, `orders_payments` with formula CHECKs and guard triggers.

### Added (2026-11-25, session 11)

- **merchant-web** (`apps/merchant-web`, port 3001): invitation acceptance, sign-in, memberships, branch status, busy mode, details, opening hours and closures in the branch time zone, menu management, availability, stock counts and the owner team page, on the real API through a BFF with the same security as admin-web.
- **API:** store responses (`StoreDto`) now include `currency: {code, exponent}` from the merchant's market.
- **CI:** merchant-web unit and Playwright tests run after admin-web's.

### Added / changed (2026-11-25, session 10)

- **Decisions:** owner approvals for D-003a … D-025 recorded; lifecycle, money, custody and inventory designs corrected (see `docs/open-decisions.md`).
- **Markets** (D-004): `/admin/geo/markets`; cities require `marketId`; ledger postings require `marketId` and the database refuses mixing markets. Admin-web market management.
- **Security:** auth routes keep a bounded rate limit when Redis is down and are limited per hashed identifier as well as per IP.
- **Merchants** (D-022): admin API `/admin/merchants…`, merchant portal `/merchant/…`, invitation acceptance; derived MERCHANT role allows merchant-web sign-in; new setting `MERCHANT_INVITATION_TTL_HOURS` (default 72). Admin-web merchant onboarding screens.
- **Catalog and inventory:** branch catalog (variants, options, availability, soft delete) and tracked stock (counts, reservations primitives) under `/merchant/stores/:storeId/…`.
- **Configuration:** new `SESSION_COURIER_MOBILE_ABSOLUTE_MINUTES` / `SESSION_COURIER_MOBILE_IDLE_MINUTES` (30 d / 7 d); merchant web defaults now 7 d / 12 h; idempotency records kept 72 h.

### Added (2026-11-25, session 9)

- **admin-web Geography screens** (T-WEB-011), shown to staff with `geo.manage` (Operations and super admins):
  - `/geo`: list cities, create a city, activate or deactivate it.
  - `/geo/$cityId`: list service areas with their area in km² and an outline preview; create an area or replace its boundary by pasting GeoJSON (a geometry, a Feature, or a one-feature FeatureCollection such as a geojson.io export); activate or deactivate it.
  - API validation errors are shown in plain language, including the PostGIS reason for an invalid shape.
- **BFF:** API error details are now passed to the UI (`ApiFailure.details`).

### Changed (2026-11-25, session 9): container image

- **Runtime image 908 MB → 448 MB** (T-FOUND-012): a build-stage prune removes the Prisma CLI toolchain (pulled in as an optional peer), unused Prisma query compilers, type declarations and source maps. The `migrate` image is unchanged. Verified in production mode (API, worker, migrate).

### Security (2026-11-25, session 9)

- `effect` (used only by Prisma's config loader) overridden from 3.20.0 to 3.22.5 for GHSA-7589-6fvf-x4pw (ReDoS). `pnpm audit --prod` is clean.

### Changed (2026-11-25, session 9)

- **API:** `/api/v1/admin/geo/*` accepts JSON bodies up to 512 kB so detailed boundaries (up to 10 000 positions) fit; all other routes keep the 100 kB limit.

### Added (2026-11-25, session 8)

- **Cities and service areas** (T-GEO-001, ADR-0010): PostGIS installed in an `extensions` schema; `cities` and `service_areas` tables (geography MultiPolygon with GiST index and validity CHECK).
- **Admin API** (permission `geo.manage`, held by OPS_ADMIN and SUPER_ADMIN per D-017c, every change audited): `GET/POST /admin/geo/cities`, `PATCH /admin/geo/cities/:cityId`, `GET/POST /admin/geo/cities/:cityId/service-areas`, `PATCH /admin/geo/service-areas/:areaId`. Boundaries are GeoJSON Polygon or MultiPolygon.
- **`ServiceAreaQueries.findAreaFor({lat,lng})`** for catalog, checkout and dispatch: smallest active area in an active city.
- **Migration:** `geo_core`.

### Added (2026-11-25, session 7)

- **Ledger engine** (T-LEDGER-001, D-013, ADR-0009): `ledger_accounts`, `ledger_transactions` and `ledger_entries`, with `LedgerService` (`ensureAccount`, `post`, `reverse`, `balance`) for other modules. PostgreSQL enforces balance, immutability, currency consistency, append protection and single reversal. Posting is idempotent per source event. No business postings or account codes yet (D-011, D-012). No HTTP API changes.
- **Migrations:** `ledger_core` and `ledger_guards`.

### Added (2026-11-25, session 6)

- **admin-web staff management:**
  - `/staff` page to create platform staff accounts, shown only with `roles.platform.manage`;
  - role grant and revoke on the user page;
  - public `/reset-password` page, which is how new staff set their first password and also works as forgot-password.
- **API:** `GET /me` and `PATCH /me` now also return `permissions`, the caller's effective permissions computed by the server, so clients never re-implement the role-to-permission mapping.
- **Tests:** a second Playwright journey covering staff creation, password set via an emailed code delivered by the real worker, MFA enrolment, and least-privilege checks.

### Added (2026-11-25, session 5)

- **Customer addresses (T-USER-001), new `customers` module:**
  - endpoints `GET/POST /me/addresses`, `GET/PATCH/DELETE /me/addresses/:id` and `POST /me/addresses/:id/default`;
  - owner-only access (another customer's address returns 404);
  - soft delete, and a single default address enforced by the database;
  - a limit of 20 addresses per customer;
  - map-pin and phone validation;
  - `AddressQueries.snapshotFor`, the contract ordering will use to copy an address into an order.
- **`identity.public.ts`:** the identity module's public contract for other modules.
- **New permission `addresses.own`:** granted to customers; account-level permissions are no longer implied by SUPER_ADMIN.
- **Logging:** address details, courier notes and contact phones are redacted from logs.

### Added (2026-11-25, session 4)

- **`apps/admin-web`:** the platform administration console, built with TanStack Start, Query, Form and Zod, and Tailwind 4.
  - Screens: staff sign-in, mandatory TOTP enrolment showing the recovery codes once, MFA verification, account overview, and user lookup with suspend/activate.
  - All screens use the real API through `@dp/api-client`.
- **Browser session security (BFF, T-AUTH-010):**
  - API tokens live only in an AES-256-GCM sealed, HttpOnly, SameSite=Strict cookie (`__Host-` and `Secure` in production).
  - TanStack Start CSRF middleware on every non-GET request.
  - Server-side refresh with single-flight de-duplication.
  - Security headers.
- **Tests:** Vitest unit tests for the BFF helpers, and a Playwright end-to-end journey against the real API and test database (also added to CI).

### Fixed (session 4)

- A pre-hydration native form submission could send login credentials as URL query parameters. Forms now use POST, and submit buttons are disabled until hydration.

### Added (2026-11-24, session 3)

- **Identity and access API (D-002, D-017, ADR-0006):**
  - Customer registration (phone + password), and login per client (phone for mobile, email for web).
  - Refresh rotation with reuse detection, logout, session listing and revocation.
  - Progressive lockout.
  - OTP verification through the worker, with HMAC-hashed codes and database limits.
  - Password reset and change, and phone/email change.
  - TOTP MFA with recovery codes; MFA is required for platform staff.
  - Permission-based RBAC with escalation rules.
  - Admin staff creation, suspension and activation, and role grants.
  - Security audit events.
- **Operator tools:**
  - `admin:bootstrap` creates the first super admin, with no hard-coded credentials.
  - `secrets:generate` produces Ed25519 JWT keys, the OTP HMAC secret and the MFA encryption key.
- **Rate limiting:** Redis-backed per-IP limits, with a stricter limit on auth routes (fail-open).
- **Contract tooling:**
  - `pnpm openapi:lint` (Redocly), also run in CI.
  - The OpenAPI document declares bearer security, with explicit public routes.
  - New `@dp/api-client` typed TypeScript client package.

### Changed (session 3)

- **Shutdown order:** producers (outbox relay, consumer) now stop before the Prisma and Redis connections close. This fixes an intermittent process hang.
- **Removed `@nestjs/throttler`:** it is incompatible with ESM NestJS 12 under Jest.

### Changed (session 2)

- **Outbox:**
  - at-least-once delivery made explicit;
  - lease fencing;
  - lost-job re-dispatch;
  - aggregate versions;
  - retention cleanup.
- **Idempotency:** completion is fenced and atomic with the business transaction.
- **Database roles:** separate migration and runtime roles. The audit log is append-only for the app role, and insert time is stamped by the database.

### Added (2026-11-24, session 1)

- **Planning:**
  - Technical and business review of the approved plan (`docs/technical-review.md`, 42 findings).
  - Decision register (`docs/open-decisions.md`, D-001 to D-026).
  - `IMPLEMENTATION_PLAN.md` and `TASKS.md` (122 tasks).
  - Full documentation set under `docs/`, plus ADRs 0001–0005.
- **Monorepo:**
  - pnpm 12 workspace with pinned versions.
  - Shared TypeScript, ESLint and Prettier configuration.
  - `.gitattributes` forcing LF line endings.
- **Backend foundation (`apps/api`):** NestJS 12 (ESM) with two entrypoints, the HTTP API and the worker.
  - Zod environment validation that fails fast.
  - Pino logging with redaction and request-ID correlation.
  - Standard success and error envelopes with stable error codes.
  - Strict DTO validation.
  - Helmet, CORS allow-list and a 100 kB body limit.
  - OpenAPI generation, exported in preview mode to `packages/api-spec/openapi.json`.
  - Health endpoints: `GET /api/v1/health/live` and `/health/ready`.
- **Data platform (Prisma 7.10 + PostgreSQL 18/PostGIS):**
  - Migration `platform_foundation` creating `outbox_messages`, `processed_messages`, `idempotency_records` and `audit_logs`.
  - Hand-written constraints, including an append-only trigger on the audit log.
- **Reliable messaging:**
  - Transactional outbox writer.
  - Relay using `FOR UPDATE SKIP LOCKED` with leases and backoff.
  - BullMQ publisher with job-ID de-duplication.
  - Consumer with per-handler exactly-once database effects.
- **Idempotency service:** replay, key-reuse 422, in-progress 409, and lease takeover.
- **Infrastructure:**
  - Docker Compose for local PostGIS and Redis, bound to localhost, with Redis AOF and `noeviction`.
  - Multi-stage non-root Dockerfile with a `migrate` target.
  - GitHub Actions CI workflow (not yet executed).
- **Tests:** 20 unit, 12 e2e and 19 integration tests, run against real PostgreSQL and Redis.
