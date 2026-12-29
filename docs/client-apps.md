# Client applications: web (merchant and admin) and mobile (customer and courier)

> **Status:**
> - `apps/admin-web` **[Implemented]**: login, mandatory MFA (enrolment and verification), password reset, overview, user lookup with suspend/activate and role management, staff creation, and geography (cities and service areas with GeoJSON paste and an outline preview), all against the real API. Navigation shows features based on the permissions `GET /me` returns; the API enforces every action.
> - `apps/merchant-web` **[Implemented]** (session 11): invitation acceptance, sign-in (MFA when the account has it), memberships home, branch status/busy/details/hours/closures, menu (categories, products, variants, options, availability), stock counts for TRACKED branches, and the owner team page. Same BFF security as admin-web (below); its cookie has its own name (`dp_merchant_session`) and a 7-day max age (D-002c). Runs on port 3001.
> - Flutter apps **[Foundation]** (session 18): `apps/customer-mobile` and `apps/courier-mobile` are app shells on the shared session layer `packages/mobile-core` and the generated Dart client `packages/api-client-dart` (ADR-0013). Screens start with T-MOBILE-002 and T-MOBILE-005. No Android or iOS build has been verified yet.
>
> Sources: plan §18 and §19. Every screen calls the real API through `@dp/api-client`; mock dashboards do not count as done.

## Shared rules

- **No duplicated business logic.** The client displays what the server computed: totals, allowed actions and states. Clients may show the transitions the API reports as allowed, but they never decide them.
- **Generated clients:**
  - TypeScript comes from `packages/api-spec/openapi.json`. The tool is chosen in T-FOUND-017, with `openapi-typescript` plus `openapi-fetch` recommended because they are lightweight and type-only.
  - Dart uses `openapi-generator` (`dart-dio`) in T-FOUND-018.
- **Order numbers.** People see `#` and the server's `orderNumber` (T-ORDER-015). No client computes a reference from an id; ids stay in routes and keys only.
- **UI states.** Loading, empty, error and offline states are explicit. Errors are shown from `error.code` mapped to localised messages.
- **Language and layout.** Arabic is the primary language, with RTL layouts, and English is secondary.

## Web apps: `apps/merchant-web`, `apps/admin-web`

| Concern | Choice |
|---|---|
| Framework | React + TanStack Start (SSR, server functions as a thin BFF) |
| Routing | TanStack Router (file routes) |
| Server state | TanStack Query. Socket events trigger `invalidateQueries` for the affected keys. |
| Forms | TanStack Form + Zod. The server remains authoritative and its `VALIDATION_FAILED` details are mapped to form fields. |
| Styling | Tailwind CSS. A shared UI kit is optional later (`packages/ui`). |
| Auth | BFF login stores tokens server-side and sets an HttpOnly cookie. Server functions forward the bearer token to NestJS. CSRF protection is applied to mutations (plan §18.4). |
| Realtime | `socket.io-client` authenticated with a BFF-issued ticket (TR-A20) |
| Testing | Vitest for units if approved (otherwise Jest), and Playwright for critical flows (plan §21.1) |

The folder structure follows plan §18.2 and §18.3 (`routes/`, `features/<area>/`, `components/`, `lib/api|auth|websocket|validation`).

Delivery order (vertical slices):

1. Login
2. Merchant order board, with live updates
3. Admin order monitor
4. Catalog and inventory
5. Admin directory
6. Dispatch
7. Finance
8. Audit and support

## admin-web: BFF session security (T-AUTH-010, implemented)

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as admin-web server (TanStack Start BFF)
  participant A as NestJS API
  B->>S: POST /_serverFn/login (same-origin; CSRF middleware checks Sec-Fetch-Site/Origin)
  S->>A: POST /api/v1/auth/login {clientType: ADMIN_WEB}
  A-->>S: access JWT (10 min) + refresh token + mfa state
  S-->>B: Set-Cookie __Host-dp_admin_session = AES-256-GCM sealed {tokens, mfa}; HttpOnly; Secure; SameSite=Strict
  B->>S: GET/POST /_serverFn/... (cookie only — no token in the browser)
  S->>S: unseal; refresh if expiring (single-flight per refresh token)
  S->>A: Authorization: Bearer <access>
```

| Control | Implementation |
|---|---|
| Token storage | Tokens exist only in the sealed cookie, which JavaScript cannot read, and in BFF memory. The browser bundle contains no secrets or crypto (checked in the build output). |
| Cookie | `__Host-` prefix with `Secure` (production), `HttpOnly`, `SameSite=Strict`, `Path=/`, 12 h max-age. `COOKIE_SECURE=false` is allowed only on localhost; config refuses it when deployed. |
| CSRF | TanStack Start `createCsrfMiddleware` runs on every non-GET request (Sec-Fetch-Site `same-origin`, with an Origin/Referer fallback). Together with SameSite=Strict, this also blocks sibling subdomains. Verified by e2e: a cross-site POST returns 403. |
| Authorization | Every server function enforces the session itself. Route `beforeLoad` guards are only for navigation. **All permission decisions stay in the NestJS API.** |
| MFA | The session's MFA state comes from the API and is sealed in the cookie. Staff are routed to enrolment or verification, and the API enforces it independently (`403 MFA_REQUIRED`). |
| Refresh | Proactive refresh 30 s before expiry. A `RefreshCoordinator` de-duplicates parallel refreshes, so concurrent requests cannot trip refresh-reuse detection. **Limitation:** this works per BFF process. Several instances need sticky sessions or a shared store. |
| Headers | `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'; object-src 'none'`, `nosniff`, `Referrer-Policy: same-origin`. A full script CSP is pending (T-SEC-004). |
| Configuration | `API_BASE_URL`, `SESSION_SECRET` (base64, 32 bytes), `COOKIE_SECURE` (`apps/admin-web/.env.example`). The example secret is refused when deployed. |

**Courier pay (session 24, T-DELIVERY-010, ADR-0016):** `/courier-pay` (`policies.read`) lists every version of a market's pay rules with where each applies (whole market, city or delivery zone, by name), the pay, the validity window and the state (in force, replaced, ended, starts later; code in `data-status`), and warns when no market-wide rule is in force. With `policies.finance.manage` it adds a version (fixed per delivery, or base + per km) and ends one. Development fixtures are marked; the page never creates one.

**Language (T-WEB-010, session 24):** the console follows the merchant portal's approach (see the merchant-web table below): `src/i18n/messages.{en,ar}.ts`, `useT()`, `useDescribeError()` (which appends the API's details for boundary, policy and market-readiness errors), the shared `dp_lang` cookie, logical layout classes. Status cells show a translated label and keep the code in `data-status`. Policy titles, descriptions and field labels come from the API registry in English; `src/i18n/policy-texts.ts` holds their Arabic by policy key and field name and falls back to the API text, and a unit test fails when the registry gains a policy or field without Arabic. Texts written to shared history (restore and suspension reasons) are always English.

**Not yet done:**

- **Production runtime:** the build emits a standard `fetch` handler. Running it on Node needs the Nitro adapter, which the bundled Start docs reference as `nitro-nightly`; this is evaluated in T-OPS-003 (deployment) before adding it.
- **Maps (ADR-0053):** `packages/map-web` (`@dp/map-web`, MapLibre) serves both consoles; `src/components/console-map.tsx` gives it the tile policy, language and theme. `data-map-source` on the map says what is drawn: `vector`, `raster`, `none`, `failed` or `loading`.
  - **Live map** (`routes/_authed/live-map.tsx`): couriers, deliveries, stores and zones of a market, counts, search, and the panel of one delivery with its route and the assign form. Lists repeat everything the map shows.
  - **Zones** are drawn on the map in the city page: add, move and delete corners, undo, and a check for crossing lines. The GeoJSON box stays.

**Tests:**

- `apps/admin-web/tests/unit` (Vitest): cookie sealing and tamper rejection, refresh timing, refresh de-duplication, MFA routing.
- `tests/e2e/admin-console.spec.ts` (Playwright, real API and test DB): the complete staff journey. `shell.spec.ts` covers the menu and small screens.
- Run with `pnpm --filter @dp/admin-web test:e2e`. It needs the infrastructure up and must not run at the same time as the API integration tests.

## merchant-web (T-WEB-001, T-WEB-004, implemented)

The server layer is a copy of admin-web's (sealed cookie, CSRF middleware, refresh coordinator, security headers); `src/server/call.ts` wraps each API call so every server function returns `{ok, value}` or the API's error code. Extracting a shared `packages/web-bff` is a later refactor; until then a security fix to either copy must be applied to both.

| Concern | Rule |
|---|---|
| Authorization | Controls are shown from `GET /merchant/memberships` → `capabilities`. The API checks membership, branch scope (404 outside it) and the capability (403) on every call. |
| Money | Amounts travel as minor-unit digit strings. `src/lib/money.ts` converts for display and entry with the exponent the API reports (`StoreDto.currency`), using strings and BigInt only; input with more decimals than the currency allows is refused. No rounding or pricing rules live in the client. |
| Time | Hours and closures are in the branch's city time zone (`StoreDto.timezone`), not the browser's. `src/lib/zoned-time.ts` converts closure inputs to instants with Intl (DST-aware); labels name the zone. A closing time of 00:00 is sent as 24:00 (end of day). |
| Invitation codes | Typed or read from the URL fragment (`#code=`), then removed from the address bar; never sent in a query string. |
| Language (T-WEB-012) | Arabic by default, English by choice. Texts live in `src/i18n/messages.en.ts` (defines the keys) and `messages.ar.ts` (the compiler and `tests/unit/i18n.test.ts` check they match); screens read them with `useT()`, API error codes with `useDescribeError()`. The choice is the `dp_lang` cookie (`__Host-dp_lang`, `Secure`, over HTTPS; a preference, not a secret), read on the server for the first render; switching reloads the page. `<html lang dir>` follows it, so layouts use logical Tailwind classes (`ms-`/`me-`, `ps-`/`pe-`, `text-start`/`text-end`), never `ml-`/`mr-`/`text-left`. Amounts, emails, codes and phone numbers sit in `<bdi>` or `dir="ltr"`; dates use `intlLocale()` (ASCII digits in Arabic). Number fields accept Arabic-Indic digits (`src/lib/digits.ts`). Hand-written catalogues instead of an i18n library while the portal has a few hundred texts; move to message files when translators need them. |

**Account security (T-SEC-007):** `/account` in both consoles and a shared screen in `mobile-core` (`account.dart`) for both apps: change password (a wrong current password is a 401 that must not end the session; the consoles' BFF and the mobile interceptor check the code) and signed-in devices. The consoles pass the browser's user agent to the API at sign-in; the apps send `dp-app (Android|iOS)`.

**Order board (session 13, T-WEB-002):** the Orders tab shows New / Accepted / Preparing / Ready with a countdown computed from the server's `secondsToAccept` (a wrong device clock cannot mislead staff), one-click actions sending `expectedStatus` and a fresh Idempotency-Key per click, a detail panel with reject reasons, and "(n) New orders" in the tab title. It refreshes every 5 s until Socket.IO (T-RT-001) pushes changes.

**Invitations (session 27, T-AUTH-019, ADR-0020):** the invitation page offers "I am new here" and "I already have an account". An existing account enters its password, then the code sent to the invited email, and becomes a member without a new account; the new-account form switches there by itself when the email already has an account. A signed-in member whose email is not verified is sent to that page.

**Known gaps:** product images (T-CATALOG-003); live push updates and an audible new-order alert (T-RT-001).

**Store couriers (T-DELIVERY-011, ADR-0041):**

- **merchant-web** `/couriers/:merchantId` (capability `couriers.manage`): couriers and nominations, nominate by phone (the answer is the same whether or not an account uses the number; a branch-limited manager picks only their branches), withdraw a pending nomination, end an employment with a reason. Statement details list the delivery fees that moved to the platform.
- **admin-web:** courier kind and employer on the lists and profile, with a kind filter; no cash limit, pay or bonus action for a store courier; the delivery leg in words with "Give to platform couriers" (STORE_FIRST, still searching); cash differences show who holds the cash, and store cash can only be closed with no ledger effect. The Courier cash page takes the kind and employer from the cash response, so Finance needs no `couriers.manage`.
- **customer app:** where a nominee answers (ADR-0041). While a nomination waits for the account's verified phone, home shows an entry to the list, with accept and decline; after accepting it says that Operations must approve and that they then sign in to the courier app with the same phone. Nothing shows while loading, when there is none or when the request fails. Home carries the entry (the account area added by T-MOBILE-008 repeats it).
- **courier app:** a signed-in courier already has a profile, so the work screen shows an entry only while a nomination waits, to decline it, and says why it cannot be accepted. On the store leg the employer is named, no pay amount is shown and the cash goes to the employer; earnings and statements say store deliveries are not counted there.

**Look (T-DESIGN-004):** [design-system.md](design-system.md), "In the merchant portal".

**Customer home by kind (T-MOBILE-010):** home shows the delivery address, the order on its way (from `GET /orders`; nothing on failure), a grid of the kinds `GET /store-types` returns for the address, and what is open now. With one kind the grid is skipped and its stores show directly, with filters. `/kinds/:code` lists one kind with "Open now" and "4 stars and more", pages while scrolling and refreshes on pull. Order, open state and next opening come from the server. A store shows its cover and logo, or an icon from its type's icon key (a plain storefront for an unknown key).

**Home banners (T-CONTENT-001):**

- **Admin console** `/banners` (`banners.manage`), one market at a time: add a banner with its picture, the alternative text in Arabic and English, a period and a position; link it to one store or one store kind of that market, or to nothing; switch it off, edit it or remove it. Times are entered and shown in the browser's time zone. The list says whether each banner is off, scheduled, running or ended, as the server computed it.
- **Customer app:** a row under the search box (under the delivery address when the market lists no store), in the order staff gave. The customer swipes it; it never advances by itself. It takes no room with no banners, while they load or when the request fails. A banner opens its store or kind; its alternative text in the app's language is what a screen reader says, and what shows if the picture cannot be fetched. The list is read again when the delivery address changes and on pull to refresh, so a banner that ends while the home is open stays until then.

**Tests:** `apps/merchant-web/tests/unit` (Vitest, 18: session cookie, money, branch time zone, hours) and `tests/e2e/merchant-portal.spec.ts` (Playwright, 2 journeys on the real API and test DB; seeding goes through the real admin API, never raw SQL). Run with `pnpm --filter @dp/merchant-web test:e2e`; not at the same time as the other database suites.

## Mobile apps: `apps/customer-mobile`, `apps/courier-mobile` (Flutter)

| Concern | Choice |
|---|---|
| State and dependency injection | Riverpod (code generation optional) |
| Navigation | go_router with auth-aware redirects |
| HTTP | Dio plus interceptors: auth header, single-flight refresh with no refresh loop (a failed refresh logs the user out), request ID, and error mapping to typed failures |
| Secure storage | `flutter_secure_storage` for tokens |
| Realtime | `socket_io_client`. After reconnect, the app always refetches from REST (plan §19.4). |
| Location (courier) | Foreground service or background location while on an active delivery or available. Adaptive interval of 5–15 s, buffered upload when offline, with battery and permission handling. Must be tested on real devices (plan §19.4, §25). |
| Push | `firebase_messaging` (D-019 covers SMS separately) |
| Structure | Plan §19.3: `core/`, `shared/`, `features/<name>/{data,domain,presentation}` |
| Tests | `flutter_test` for unit and widget tests, `integration_test` for flows |
| Monorepo | Dart tooling. Melos only if shared Dart packages grow (plan §7). |

Courier offline rule (plan §21.2 #10): before any state-changing action after a reconnect, the app fetches `GET /courier/deliveries/current` and sends `expectedStatus`. A `409` response means the app shows the server's current state.

**Foundation (session 18, ADR-0013):**

- **Workspace:** a Dart pub workspace (root `pubspec.yaml`, one `pubspec.lock`). No Melos.
- **API client:** `dp_api_client` is generated by swagger_parser (Dio methods, plain codecs). It is not committed. Run `pnpm mobile:get`, then `pnpm mobile:generate`.
- **`dp_mobile_core`** gives both apps `MobileApi.create(ApiConfig.fromEnvironment(ClientApp.customer))`:
  - the app's fixed client type at sign-in;
  - tokens in secure storage, one key per app;
  - a single-flight refresh, written to storage before retries; a refused refresh ends the session;
  - public operations never send or refresh a token;
  - a request ID on every call;
  - failures as a sealed `ApiFailure` (`ServerRejection` with the stable code, `SessionEnded`, `NetworkUnavailable`, `RequestCancelled`, `UnexpectedResponse`). Wrap calls in `callApi`.
- **Running an app:** `flutter run --dart-define=API_BASE_URL=http://10.0.2.2:3000` (Android emulator). Release builds need an HTTPS origin.
- **Checks:** `pnpm mobile:format:check`, `pnpm mobile:analyze`, `pnpm mobile:test`. CI runs the same in its `mobile` job, with no device builds yet.
- **Identifiers:** `com.deliveryplatform.placeholder.*` until the owner picks the store names.
- **Android build in CI:** the `android` job builds debug APKs of both apps after the `mobile` job. It is not signed for release; release builds still use the debug keys until signing is set up.

**Customer app shell (session 19, T-MOBILE-002):**

- **Screens:** sign-in, registration, phone verification, password reset by SMS code, a placeholder home and sign-out.
- **Registration** keeps the `CUSTOMER_APP` session the API issues. The verify screen then uses the code already sent and never asks for a second one by itself; the server would refuse it as too soon. After an app restart the user taps "Send code".
- **Routing:** one `GoRouter` for the app's lifetime, refreshed by the session stream, the profile and the pending phone code. The redirect is a pure function (`core/routing/gate.dart`, tested as a table, including a check that no redirect loops):
  - restoring goes to splash;
  - signed out allows only the public screens;
  - signed in shows splash until the profile loads, then home.
- **Phone verification (owner decision, session 20):** an unverified customer browses freely, and home shows a "Confirm your number" banner. Right after registration the verify screen shows first, with "Later". Checkout sends an unverified customer to `/verify-phone?next=/checkout` and returns there once confirmed; only known in-app places are accepted as `next`.
- **Language:** Arabic and right to left by default; English when the device's language is English. Strings live in `core/l10n/app_strings.dart` (hand-written; switch to `gen-l10n` when translators need files).
- **Error messages:** each auth error code has an Arabic and an English message. Anything else shows a generic message with the request ID.
- **Digits:** Arabic-Indic and Persian digits are sent as ASCII. Phone and code fields stay left to right inside the RTL layout.
- **Offline start:** a failed profile load shows a retry on splash; nothing retries automatically.
- **Tests:** widget tests use `package:dp_mobile_core/testing.dart` (the scripted API) on the real Dio, session, router and screens.
- **Verified on a real phone** (session 19, Android 14): registration, the development SMS code, phone confirmation, home, sign-out, sign-in and a wrong password, against the local API.

**Running on a phone (Windows development machine):**

1. Prerequisites:
   - Android SDK Platform 36, NDK 28.2.13676358, and the SDK command-line tools with licenses accepted;
   - `flutter config --android-sdk <path>` if the SDK is not in the default folder.
2. Start the infrastructure, the API (`pnpm dev`) and the worker (`pnpm dev:worker`, which sends SMS codes).
3. Enable USB debugging on the phone, then run `adb reverse tcp:3000 tcp:3000`, so the phone reaches the local API at `http://localhost:3000`.
4. Build, install and launch:
   - `flutter build apk --debug --target-platform android-arm64 --dart-define=API_BASE_URL=http://localhost:3000`
   - `adb install -r build/app/outputs/flutter-apk/app-debug.apk`
   - (or `flutter run`)
5. **Development SMS codes** are not sent: the worker stores them in Redis under `dev:otp:<challengeId>` for 10 minutes.
6. **If Gradle fails with "Unable to establish loopback connection":** this happens on Windows when the user folder has a space in its name. Set `JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=D:\gradle-tmp` (any short folder) for the build.
7. **Plain HTTP:** debug builds allow it, through the debug manifest only, so the app can reach the local API. Release builds refuse a non-HTTPS `API_BASE_URL`.
8. **Gradle:** the wrapper uses the `-bin` distribution pinned by SHA-256. On a slow connection, download the zip and place it in `~/.gradle/wrapper/dists/gradle-9.5.0-bin/<hash>/`.
9. **Gradle memory** is capped at 3 GB (the template's 8 GB got the daemon killed on 8 GB machines). **Kotlin incremental compilation is off**, because it fails with "Could not close incremental caches" when the plugins in the pub cache (C:) and the project are on different drives.
10. **Something to order:** `pnpm db:seed` (the Aden market), then `pnpm --filter @dp/api build` and `pnpm --filter @dp/api demo:store` (a demo restaurant with three fixture dishes, open all day; development only, idempotent). In the app, add an address with **Development location (Aden, Crater)** (debug builds only).

11. **A courier to sign in with:** register in the customer app and confirm the phone, then `pnpm --filter @dp/api demo:courier -- --phone <that number>`. It applies the account as a courier in Aden (motorcycle) and approves it as the first super administrator, through `CourierService`; it creates no accounts and never touches passwords (development only, idempotent).

**Courier app (session 21, T-MOBILE-005):**

- **Screens:** sign-in (COURIER_APP), password reset and a work screen with name, status, vehicle and the online/offline switch. Accounts that are not approved couriers are told why.
- **Look (T-DESIGN-003):** Work, My earnings and Account are tabs of one `StatefulShellRoute` (`shared/widgets/app_shell.dart`); every other screen opens above the bar. The answer to an offer and the next step of a delivery are in `features/jobs/job_action_bar.dart`, below the scrolling part. While there is a job, the online/offline header shrinks to one line. Today's pay is read from `GET /courier/earnings`; if that fails, the card is hidden. There is no "cash with you" figure, because the courier API has none.
- **Notification icon:** `drawable/ic_notification`, named only from Dart, so `res/raw/keep.xml` keeps it in release builds.
- **Going online** takes a location fix first (permission, GPS), then sets AVAILABLE and sends that fix at once. Without a location the courier stays offline: online but invisible to dispatch would be worse.
- **While online and in the foreground** a position goes every 15 s; dispatch ignores positions older than 2 minutes (D-008). Sharing stops when the courier goes offline, signs out or leaves the app. On return the profile is fetched again (Operations may have changed it) and sharing restarts if still online.
- **`COURIER_NOT_ON_DUTY`** on a send means the server no longer sees the courier online: the profile is reloaded and sharing stops.
- **Signing out** goes offline first (best effort), then ends the session.
- **Background sharing** (screen off, other app in front) is T-MOBILE-007.
- **Verified on an Android 14 phone:** sign-in, online, 5 positions in about a minute, offline, sign-out.

**Earnings (session 24, T-DELIVERY-010):** the bottom bar opens **My earnings**: today or the last 7 days (from local midnight), the total, the number of deliveries (Arabic number agreement) and each delivered order with its pay. Only orders handed to the customer count.

**Photos of a failed delivery (T-DELIVERY-014, D-066; no phone or Android/iOS build tried yet):**

- The report sheet and, after reporting, an incident card on the work screen offer **Take a photo** and **Choose a photo** (`image_picker`, behind `PhotoPicker`). The report is sent first and never waits for a photo; a failed upload is retried alone.
- The picker is asked for at most 2048 px and quality 80; only JPEG or PNG by their first bytes, at most 10 MiB, is sent. The signed storage URL is used by `SignedUpload` (mobile-core): no API token, no redirects, never logged.
- The card lists the courier's own files (name, time, marked as wrong) with **Mark as wrong**. There are no download links, so only photos taken in this session have a thumbnail; unsent photos are held in memory and are lost when the app closes.
- The API lists no open incidents for a courier, so the app remembers the delivery it reported (secure storage) until the courier closes the card; a second failed delivery replaces it. Android: a photo taken while the app was killed is recovered only for the delivery and courier it was opened for.
- Permissions: none added on Android (the app declares no `CAMERA` permission, so the camera app is used without one). iOS has camera and photo library usage descriptions.

**Courier offers and delivery (session 22, T-MOBILE-006):**

- **Offer card:** store, straight-line distances (marked as estimates), the courier's pay (session 24, D-011), cash to collect and a countdown from the server's `secondsLeft`, measured with a local stopwatch so the device clock does not matter. Accept keeps one Idempotency-Key per offer. No customer details before acceptance (D-023).
- **Delivery card:**
  - pickup and drop-off, the customer's name, address, notes and phone, the items, the cash and the pay fixed at acceptance;
  - **Call** opens the dialler; **Map** opens the phone's own maps app (`geo:` on Android, Apple Maps on iOS). It stays as a fallback beside our own route screen.
  - **Door instructions (T-ORDER-017):** what the customer chose (call on arrival, don't ring the bell) stands above their note, in the language of the courier. A code the app does not know is left out.
  - **Small map (T-MOBILE-012, `features/jobs/route_map.dart`):** the store and the customer on a still map, when `GET /maps/tiles` is on and covers both. "Open route" leads to the route screen.
  - **Route screen (T-MAPS-006, `features/jobs/route_screen.dart`):** full screen, over the bottom bar: the way by road, the next turn, the time and distance left, the courier's position every 2 seconds, follow or whole-route view, call, the phone's maps app, and the same next-step button as the delivery card. Off the way for several positions in a row, it asks for a new route. The position is used on the phone; what is sent to the server while on duty has not changed. Without routing it shows a straight line and says so. It gives no voice instructions.
- **One next step per status:** arrived → picked up (enabled only when the order is READY) → departed → delivered.
  - **Delivered** asks for the cash kept, prefilled with the amount due, Arabic digits accepted. A different amount warns that a discrepancy will be recorded.
  - **A dispute** is a separate text button below **Confirm delivery**, confirmed in a dialog. The main action never sends one.
  - **Before pickup** the courier can give the delivery back with a reason. **After pickup** they report a problem instead, with the D-009 causes and the number of contact attempts.
- **Safe retries:**
  - every action sends the status shown (`expectedStatus`) and keeps its Idempotency-Key until it succeeds;
  - after a network failure, the next tap fetches the delivery first and acts only if it is unchanged (plan §21.2 #10);
  - a 409 shows the delivery as it is now.
- **Polling:** every 5 s, the active delivery first, then an offer when online; in the background too while on duty (below). Socket.IO replaces this later (T-RT-001/002).
- **On duty in the background (session 23, T-MOBILE-007):**
  - while online, a location stream runs under the geolocator plugin's foreground service, with an ongoing "You are on duty" notification and a wake lock (Android). On iOS it uses background location updates (`UIBackgroundModes` location); this is configured but not verified on a device;
  - it starts only while the app is in front (an Android rule), so when going online or opening the app while online. It stops when going offline, signing out, or when the server says off duty;
  - while it runs, position sharing (15 s) and offer checks (5 s) continue with the screen off or another app in front. If it could not start, they pause in the background;
  - a new offer rings: a high-priority notification (`flutter_local_notifications`) with the store and the cash, and tapping it opens the app. It is cleared when the offer is accepted, declined, expired or taken;
  - going online asks for notification permission (Android 13+). If it is refused, the work screen shows a hint;
  - **Android setup:** `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `WAKE_LOCK`, core library desugaring, and `compileSdk` 37 (targetSdk unchanged);
  - **not covered:** a closed app or a reboot (that needs push, T-NOTIFY-003), and vendor battery savers that kill foreground services.
- **Development location** (debug builds only): a switch on the work screen shares a fixed point in Aden instead of the GPS, so a phone anywhere can take the demo store's deliveries.
- **End-to-end test on a phone:** order in the customer app → accept, prepare and mark ready in the merchant portal → offer, accept, arrived, picked up, departed and delivered in the courier app.
  - **Merchant account:** the demo store needs an owner. In the admin web, invite an email that is not registered yet (Merchants → the store → Invite a member), then accept it at `/accept-invitation` on the merchant portal.
  - **Development codes:** password-reset and phone codes go to Redis (`dev:otp:<challengeId>`), not by email or SMS.
  - **Memory:** on an 8 GB machine, stop the admin and merchant web servers while Gradle builds.

**Customer browse, cart and checkout (session 20, T-MOBILE-003):**

- **Delivery address:** a point plus a label and a landmark description. Browsing and the quote use the same address, so a store shown can deliver there.
  - The point is the device location (`geolocator`, when-in-use permission) or, when `GET /maps/tiles` is on, chosen on a map (T-MOBILE-009, `features/addresses/map_picker.dart`): the map moves under a fixed pin and needs no permission. It opens at the point already chosen, else the current delivery address, else the middle of the tile area (points outside the area are passed over), else the device location. The map is that of the point's or address's city; using the device location in another city changes to the map of that city (T-MAPS-007). Only "Confirm" changes the point; opened on the middle of the area, it stays disabled until the map is moved or the device location is used. A small still map then shows it, or says it is outside the mapped area. Without tiles the screen has no map. The API still decides coverage.
  - **Instruction buttons (T-ORDER-017, `features/checkout/delivery_instructions.dart`):** two optional buttons under the address at checkout; the order page repeats the choice. The app sends the field only when something is chosen, and another choice after a lost answer is a new request.
  - **Delivery fee (T-PRICING-006):** store cards show "Delivery X" or "Free delivery" when the server sends the fee, otherwise nothing.
  - **Served or not, near or far (T-MOBILE-012):** once the pin has rested for 400 ms the picker asks `GET /coverage`. Where nothing delivers it says so and "Confirm" is disabled; an unanswered question blocks nothing. The form says the same for the device location and does not save. The store application uses the same picker without these checks (`forDelivery`). An address more than 2 km (`farAwayMeters`, D-122) in a straight line from the device is hinted here and at checkout, and never refused. The hint uses the location only if it was already allowed: it never asks, and the position is compared on the phone and not sent.
  - **Place search (T-MAPS-006, `features/addresses/place_search.dart`):** a search box on the picker when `searchEnabled`; a result only moves the map. The line "near …" under the pin comes from the reverse lookup and is not saved.
  - **Checkout map** (`features/checkout/checkout_address.dart`): the address on a still map, and "Change". Another address asks for a new quote.
  - **Vector map (T-MAPS-008):** where the platform has a `vectorStyleUrl`, `TileMap` draws it (`vector_map.dart`, `flutter_map_maplibre`) and nothing is limited to `bounds`; what follows about tiles, `bounds` and the cache is then the fallback ([maps.md](maps.md) 4b).
  - **Map base** (`packages/mobile-core/lib/map.dart`, `TileMap`, used by both apps; wrapped by `shared/map/base_map.dart` here; shared with order tracking; platform value of the policy): tiles in the style of the app's language and theme, with the attribution, never mirrored; pins, route lines and map buttons are shared (`map_pins.dart`, `map_widgets.dart`, `road_route.dart`); above `maxZoom` the last tiles are scaled up; nothing outside `bounds` is requested; the picker's centre stays inside `bounds`. Tiles are fetched by flutter_map's own client, never the API client. Failed tiles show a message in the picker and block nothing.
  - **Tile cache:** none when `cacheTtlSeconds` is null. Otherwise flutter_map's built-in cache (app cache directory, limited to 100 MB, trimmed when the app first uses it in a run) treats a tile as fresh for that long, then asks the server again; a stale tile is shown only if the server answers "not modified". A tile keeps the time in force when it was stored, so shortening the policy does not expire tiles already stored, and tiles stored before caching was switched off stay on disk, unread.
- **Stores:** the branches of one market at the delivery address. Where markets overlap (409 `MARKET_AMBIGUOUS`) the customer picks one. "We don't deliver here" comes from `GET /coverage`. The open state and its reason come from the server.
- **Menu:** categories, products, and a sheet for variants, option groups (min/max) and quantity. The app only enables the button; the server validates the selection.
- **Cart:** the server cart, shown as the server returns it, with no totals. Adding from another store asks first, then sends `replaceCart`.
- **Checkout:** the server quote with every component shown (zero lines hidden), cash on delivery (D-018a).
  - **One Idempotency-Key per quote,** kept across retries, so a lost response never orders twice.
  - **`QUOTE_CHANGED`:** the app loads the fresh quote the refusal names, shows it, and the customer confirms again with a new key.
  - **`QUOTE_ALREADY_USED`:** opens my orders.
  - **Unverified phone:** goes to `/verify-phone?next=/checkout`.
  - **Grocery stores** ask what to do with missing items (D-015).
- **Look (T-DESIGN-002):** theme, logo and shared colours from `package:dp_mobile_core/design.dart` ([`design-system.md`](design-system.md)). Home, search, orders and account are tabs of one `StatefulShellRoute` (`shared/widgets/app_shell.dart`); every other screen opens above the bar. Shared pieces are in `shared/widgets/ui.dart`.
- **Search (T-DESIGN-006, T-CATALOG-006):** the Search tab asks `GET /search` 400 ms after typing stops (2 letters or more) and pages while scrolling; `features/search/search_provider.dart` drops an older answer. A product opens in its store, "more matches" opens the store with its menu searched. A product found only through its description shows it. Recent searches stay on the device. The tab stays alive behind the others, so another delivery address searches again. A store's own menu is filtered on the phone, descriptions included; `core/l10n/text_search.dart` folds Arabic spelling (أ/ا, ة/ه, ى/ي, vowel marks, digits) for that.
- **Orders:** an order screen and my orders, with pull-to-refresh.
- **Where the order is (T-MOBILE-004):** while `PICKED_UP`/`EN_ROUTE`, `features/orders/order_tracking.dart` reads `GET /orders/:orderId/tracking` and follows `delivery.location_updated`. With a tile provider on (`GET /maps/tiles`, platform value) it draws a `flutter_map` 8.4.0 map (courier with the vehicle, address, the way by road and the estimated time when routing is on, attribution; never mirrored); otherwise the text only (approximate straight-line distance, age). The map is the shared base above (not kept inside `bounds`: it frames the courier and the address). A position is greyed at half of `staleAfterSeconds` and hidden at the limit. It refetches on status events and reconnects, polls no faster than `minIntervalSeconds` (30 s while live) and not while the screen is unseen. Map tiles are stored only as the policy's `cacheTtlSeconds` allows. The courier app says on the active delivery that the customer sees the position (wording: D-062). Not done: push while the app is closed (needs Firebase) and a check on a real phone.
- **The courier (T-DELIVERY-015):** `features/orders/order_courier.dart` shows who has the order (first name, vehicle), a call (the phone's dialler, `url_launcher`) and messages with the number not read. The message screen is shared with the courier app (`mobile-core`, `package:dp_mobile_core/chat.dart`): it reads again on `delivery.messages_changed`, on a reconnect and every 15 seconds in front, marks as seen only what was on the screen, and keeps one request id per message so a retry cannot send it twice. Ready-made messages only fill the box. A push opens the conversation.
- **Money:** formatted from minor-unit strings with `BigInt` and the store currency's exponent (0, 2 or 3 digits), never a floating-point number. ASCII digits inside a left-to-right isolate, so amounts read correctly in Arabic text.
- **States:** loading, error with retry, empty and offline are explicit on every screen. Providers do not retry by themselves.
- **Verified on a phone:** a real cash order placed against the local API.

## Support tickets (T-SUPPORT-002)

API and rules: [ADR-0040](adr/0040-support-tickets.md). Requesters list, open, read and reply; there is no close or reopen button, because the API has none (a reply reopens a resolved ticket inside the window, and `canReply` decides whether the reply box shows). No attachments. Internal notes, assignee and priority are not in the requester contract.

- **Both Flutter apps:** the repository, texts (ar/en) and screens are shared in mobile-core (`package:dp_mobile_core/support.dart`); each app adds routes `/support`, `/support/new?orderId=` and `/support/:ticketId`. One Idempotency-Key per content, kept on retry. The list and thread refetch on a live `SUPPORT_*` notification for that app and on reconnect (a half-typed reply is kept). The in-app notification list shows the two support types and opens the ticket.
  - **Customer:** account area (`/account`, from the home app bar) and "Support" on an order, which names it.
  - **Courier:** an entry in the Account tab and "Support" on the current delivery, which names its order (`orderId` on `GET /courier/deliveries/current`). A courier without the courier role (suspended or not approved) cannot sign in to the app, so writes from the customer app instead.
- **merchant-web:** `/support` and `/support/:ticketId`, for every signed-in member (`support.own`; the API lists the member's own tickets opened from the portal). "Ask support about this order" on the order panel names the order. No notification list: the pages refetch on the live event.

## Courier application (T-MOBILE-008)

Customer app, account area, "Become a courier" (`/courier-application`): the city (`GET /me/courier-application/cities`) and vehicle; no documents, since the API takes none. States: not applied (form), waiting, approved (work is in the courier app with the same account), rejected with the reason (may apply again), suspended with the reason, employment ended (may apply again). An unverified phone is sent to verification first. A waiting store nomination is linked, not repeated. There is no notification of the decision: the screen reads it again on resume and on pull.

## Favourite stores and order again (T-MOBILE-011)

API and rules: [api-contracts.md](api-contracts.md), "Favourite stores and order again".

- **Favourites:** the heart in a store's app bar adds or removes it. `/favourites` opens from the home app bar and from the account area, and lists the favourites that the store list would show at the current delivery address, so a closed store is listed as closed and a hidden or out-of-area store is left out.
- **Order again:** a button on a finished order. It asks the server to fill the cart, then shows what was left out or reduced and why, and which prices changed. A cart that already holds items is replaced only after the customer confirms. When nothing can be bought, the cart is left as it was. The app computes no price.
- **Text:** Arabic and English, in `features/favourites/favourite_strings.dart` and `features/orders/reorder_strings.dart`.
- **Not checked on a phone:** covered by widget tests (`test/favourites_reorder_test.dart`) only.

## Live updates (T-RT-001/002, implemented in session 24)

Contract and rooms: [realtime-events.md](realtime-events.md); reasons: [ADR-0014](adr/0014-realtime.md).

- **merchant-web:** `src/lib/live.ts` (`useLive`) loads `socket.io-client` on demand and gets a fresh ticket from the `getRealtimeTicket` server function for every connect, so the browser never sees the session. The order board refetches on any order or delivery event and on reconnect, shows a Live / Connecting / Offline badge, and plays a chime (`src/lib/chime.ts`, Web Audio) for a new order in the open branch; the sound switch is remembered in `localStorage`. Set `API_PUBLIC_URL` when the browser must reach the API at another address than the server does.
- **Mobile (both apps):** `LiveConnection` in mobile-core opens one Socket.IO connection per signed-in session (`realtimeProvider`) and sends the session's current access token on every connect, refreshing it first when it is about to expire. Tests replace the socket with `FakeRealtimeTransport` (`package:dp_mobile_core/testing.dart`).
  - **Courier:** offer and delivery events refetch the job at once; a (re)connect resyncs; polling is 15 s while live, 5 s otherwise.
  - **Customer:** the open order screen refetches on events for that order only; my orders on any order event; both on reconnect.
- **Do not name a Dart class `RealtimeClient`:** the generated API client has one (from the `realtime` OpenAPI tag). Run `pnpm mobile:generate` before analysing whenever `openapi.json` changes.

## Customer app cash limits (T-ORDER-010)

`CASH_ORDER_VALUE_LIMIT` and `CASH_ORDER_FREQUENCY_LIMIT` have their own Arabic and English text. The app is cash only, so it does not offer paying online. The API sends `details: [{field: "alternative", issue: "ONLINE"}]` when the order could be paid online; the app starts using it when it gets online checkout.

## Customer app notifications (T-NOTIFY-001, session 24)

- **Bell and list:** the home app bar has a bell with the unread count (hidden when unknown, never an error). It opens `/notifications`: the newest 50 notifications of this app, unread ones in bold.
- **Text:** each `type` has Arabic and English text in `AppStrings.notificationText`. Types this version does not know are skipped, so the server can add types before the app knows them.
- **Opening one** marks it read (idempotent on the server) and opens its order; "Mark all as read" clears the count.
- **Live:** a `notification.created` socket event for `CUSTOMER_APP` refreshes the count and the list, and so does a reconnect. Events for the courier app of the same account are ignored.
- **Not built:** older pages (the API pages with `before`), and push when the app is closed (T-NOTIFY-003).
