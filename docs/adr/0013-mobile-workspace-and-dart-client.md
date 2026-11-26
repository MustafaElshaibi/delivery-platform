# ADR-0013: Mobile workspace, Dart API client and session layer

- **Status:** Accepted (reversible)
- **Date:** 2026-11-26
- **Related:** plan §7, §11.4, §19; T-MOBILE-001, T-FOUND-018; ADR-0003, ADR-0004, ADR-0006

## Context

The customer and courier apps are Flutter (plan §3). Plan §7 leaves Melos optional, and §11.4 asks for a Dart client generated from the OpenAPI contract "with a tool compatible with the current contract". The contract has 127 paths, every response is an inline `{success, data, meta}` envelope, 153 nullable fields, 7 `allOf` and 10 `additionalProperties`, and money is a decimal string of minor units.

The access token lives 10 minutes. The refresh token is single use, and presenting an old one revokes the whole session family (ADR-0006). A client that refreshes twice in parallel logs its own user out.

## Decision

### 1. A pub workspace, not Melos

- A root `pubspec.yaml` declares a Dart pub workspace with one `pubspec.lock` at the root, committed.
- The members are:
  - `packages/api-client-dart` (`dp_api_client`);
  - `packages/mobile-core` (`dp_mobile_core`);
  - `apps/customer-mobile` (`dp_customer`);
  - `apps/courier-mobile` (`dp_courier`).
- pnpm does not manage these. Root scripts (`pnpm mobile:get`, `mobile:generate`, `mobile:format:check`, `mobile:analyze`, `mobile:test`) only call the Dart tools.
- Melos adds nothing for four packages. Revisit when there are many shared Dart packages or release scripts.

### 2. Generator: swagger_parser, Dio methods, plain codecs

- `swagger_parser` 2.3.0 is configured as `http_client: dio`, `serializer: plain` and `unknown_enum_values: preserve`. There is no build_runner step.
- **Chosen by a spike on the real contract.** It produced 597 files and `dart analyze` was clean. Money fields stay `String`, nullable fields are nullable, and `allOf` and `additionalProperties` decode.
- **`unknown_enum_values: preserve`:** an enum value that a newer server adds decodes as `...Unknown` instead of failing the whole response. App versions stay in the field long after an API release.
- **Generated code is not committed,** the same as the TypeScript client. CI regenerates it from the committed `openapi.json`, which the backend job keeps fresh, then analyzes and tests the apps against it. A renamed or retyped field the apps use fails analysis or `test/contract_test.dart`.
- **The spike found a contract defect:** the `subjectId` query parameter of the three admin policy routes had no type. The generator skipped those operations, so the parameter is now declared as a string.
- **Rejected: openapi-generator `dart-dio`.** It needs Java in CI and a built_value or json_serializable build step. It stays the fallback if swagger_parser, a young and fast-moving project, stops fitting.

### 3. Session layer in `dp_mobile_core`

- **`MobileApi.create(config)`** wires the generated client with:
  - a request ID on every call (`x-request-id`, UUID v4, as in the TypeScript client);
  - the session.
- **`SessionManager`:**
  - **Client type:** sign-in uses the app's fixed client type (`CUSTOMER_APP` or `COURIER_APP`, DC-002). An account that needs MFA (staff) gets `SignInNeedsMfa`; its partial session is revoked and nothing is kept.
  - **Single-flight refresh:** at most one refresh is in flight, and every caller waits on it. The rotated tokens are written to secure storage before any waiting request is retried.
  - **Refusals:** a refused refresh (401) ends the session and is never retried. An offline refresh keeps the session for a later try.
  - **Early refresh:** the token is refreshed 30 seconds before it expires.
  - **Sign-out** clears the device first, then revokes on the server as a best effort.
  - **Restore never hangs:** a keystore that no longer opens (after an Android backup restore or an OS upgrade) means signed out, not stuck restoring.
  - **`watch()`** gives the current state and then every change. It subscribes first, so a change in between is never lost. The apps and, later, the router use it.
- **`AuthInterceptor`:**
  - **Public operations:** the generated client marks them with an empty `openapi.security`. They never get a bearer token and never trigger a refresh, so a wrong password stays a plain 401.
  - **One retry:** an authenticated 401 refreshes and retries once. A second 401 ends the session.
- **Failures are a sealed `ApiFailure`:**
  - `ServerRejection` carries the stable code, field details and request ID;
  - `SessionEnded`;
  - `NetworkUnavailable`;
  - `RequestCancelled`;
  - `UnexpectedResponse` covers a body outside the contract, or a proxy page.
- **Storage:** tokens go in `flutter_secure_storage`, under one key per app. On iOS the accessibility is `first_unlock_this_device`, so tokens are never restored to another device.
- **Configuration:** the API origin comes from `--dart-define=API_BASE_URL`. Release builds refuse to start without an HTTPS origin.

**Shared formatting (session 21):** `package:dp_mobile_core/formatting.dart` holds the helpers with no user-facing text: Arabic-Indic digits to ASCII, phone input normalisation, and money from minor-unit strings (`BigInt`, 0/2/3 digits). Screens, strings and form widgets stay in each app, because their wording differs (the courier app has no registration).

### 4. Platforms and identifiers

- Android and iOS are scaffolded. The main Android manifest declares INTERNET, which the template only adds for debug builds.
- The application identifiers are placeholders: `com.deliveryplatform.placeholder.dp_customer` and `dp_courier` on Android, `...dpCustomer` and `dpCourier` on iOS. A store identifier is permanent once published, so the real names are an owner decision (open-decisions.md, "Still open").

### 5. Versions (exact pins, each release at least a week old)

| Tool | Version |
|---|---|
| Flutter / Dart | 3.50.1 / 3.14.0 (stable) |
| `dio` | 5.11.1 |
| `flutter_secure_storage` | 11.2.0 |
| `flutter_riverpod` | 3.5.0 (dependency injection in the apps; plan §19) |
| `material_ui` | 1.11.1 (Material moved out of the Flutter SDK; `flutter create` now depends on it) |
| `flutter_lints` | 6.0.0, plus strict casts, strict raw types, `avoid_dynamic_calls`, `unawaited_futures` |
| `swagger_parser` | 2.3.0 (2.4.0 was two days old) |

## Consequences

- **Integers decode as `num`.** The API declares integers as `type: number` (the NestJS default), so counts arrive as `num`. Declaring `type: 'integer'` in the DTOs would tighten this. It is a contract change, left for when it matters.
- **No Android or iOS build yet,** locally or in CI. The development machine has no Android SDK, and the iOS project is untested. The CI `mobile` job runs format, analysis and tests on the Dart VM. Device work (location, notifications) needs real devices (plan §19.4, T-MOBILE-007).
- **Sign-out revocation is best effort.** If the access token has already expired, the server session lives until its refresh lifetime ends. The device keeps nothing.
- **Routing, sign-in screens, Arabic and RTL** are T-MOBILE-002 and T-MOBILE-005. go_router is added then.
