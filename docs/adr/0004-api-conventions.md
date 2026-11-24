# ADR-0004: HTTP API conventions

- **Status:** Accepted
- **Date:** 2026-11-24
- **Related:** plan §11.1, §11.2, §23.1; TR-A21, TR-C01

## Decision

1. **Versioned prefix:** every route is under `/api/v1`. Routes outside the prefix return 404.
2. **Envelopes** (plan §11.2):
   - Success responses use `{ "success": true, "data": …, "meta": { "requestId" } }`, applied by a global interceptor. Handlers opt out with `@RawResponse()`, for example for provider webhooks.
   - Error responses use `{ "success": false, "error": { "code", "message", "details": [{ field?, issue }] }, "meta": { "requestId" } }`, produced by a global filter.
   - Clients branch on `code`. `message` is for humans and may be localised later.
   - Framework messages are replaced by generic ones. Unexpected errors become `500 INTERNAL_ERROR` without internals, and are logged with their stack on the server.
3. **Error mapping:** `DomainError.kind` maps to HTTP status as follows. `INVALID_INPUT` → 400, `UNAUTHENTICATED` → 401, `FORBIDDEN` → 403, `NOT_FOUND` → 404, `CONFLICT` → 409, `RULE_VIOLATION` → 422.
4. **Validation:**
   - Use class-validator DTOs.
   - Unknown properties are rejected, so clients cannot send prices, roles or statuses that the server does not expect.
   - Failures return `400 VALIDATION_FAILED` with field paths such as `items[0].quantity`. Malformed JSON returns `400 MALFORMED_JSON`.
   - JSON bodies are limited to 100 kB (`413 PAYLOAD_TOO_LARGE`).
5. **Request ID:** an inbound `x-request-id` is accepted only if it is a UUID; otherwise the server generates one. It is echoed in the response header, included in `meta.requestId`, used as the Pino `reqId`, and carried into outbox headers.
6. **OpenAPI:**
   - Success and error envelopes are documented with `@ApiEnvelopedResponse(Model)` and `@ApiErrorResponses(...)`, so generated clients see the real wire shape.
   - `pnpm openapi:export` writes `packages/api-spec/openapi.json` in Nest preview mode, which needs no database.
   - CI checks the committed contract for drift.
7. **Idempotency** (`IdempotencyService`):
   - Keys are scoped to (principal, `METHOD route`, key) and stored with a request hash.
   - The same key with the same body after completion replays the stored response.
   - The same key with a different body returns `422 IDEMPOTENCY_KEY_REUSED`.
   - The same key while the first request is still processing returns `409 IDEMPOTENCY_IN_PROGRESS`. A crashed attempt can be taken over once its 60 s lease expires.
   - Records are kept for 48 h.
   - The HTTP interceptor that reads the `Idempotency-Key` header is wired in with authentication (T-ORDER-002), because the scope needs the principal.
8. **Money on the wire** (to be confirmed by D-003): `{ "amountMinor": "150000", "currency": "YER" }`. The amount is a string to avoid JavaScript and Dart integer limits.
9. **Pagination** (to be applied from Phase 3): cursor-based, with `?limit=` (1–100, default 20) and `?cursor=`, returning `meta.nextCursor`.
