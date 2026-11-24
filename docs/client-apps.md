# Client applications: web (merchant and admin) and mobile (customer and courier)

> **Status:** [Planned]. No client app exists yet. This covers the prompt's `frontend-architecture.md` and `mobile-architecture.md`. Sources: plan §18 and §19.
> **Blockers:**
> - Web login needs D-002.
> - Mobile development needs the Flutter SDK, which is not installed on the development machine (T-MOBILE-001).
>
> Every screen must call the real API through generated clients. Mock dashboards do not count as done.

## Shared rules

- **No duplicated business logic.** The client displays what the server computed: totals, allowed actions and states. Clients may show the transitions the API reports as allowed, but they never decide them.
- **Generated clients:**
  - TypeScript comes from `packages/api-spec/openapi.json`. The tool is chosen in T-FOUND-017, with `openapi-typescript` plus `openapi-fetch` recommended because they are lightweight and type-only.
  - Dart uses `openapi-generator` (`dart-dio`) in T-FOUND-018.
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

Courier offline rule (plan §21.2 #10): before any state-changing action after a reconnect, the app fetches `GET /courier/deliveries/active` and sends `expectedStatus`. A `409` response means the app shows the server's current state.
