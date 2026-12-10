# ADR-0033: Payment provider registry

- Status: accepted for T-PAYMENT-006 (2026-12-09)
- Source: D-018a, ADR-0031

## Decision

Payment methods such as `CARD` are separate from code-registered provider adapters. A provider configuration has a sandbox or production mode and starts disabled. A development-only adapter cannot be configured for production; both the service and a database CHECK refuse `fake-sandbox` in production. Provider credentials use the same authenticated encryption helper and server key as communications, are write-only, and appear in responses only as `hasCredentials`.

The route resolver considers method, country, market and currency, filters for enabled, available and capable adapters, takes the most specific remaining scope, then orders providers by priority. An incapable adapter in a specific scope cannot hide a capable broader route. A route is selected **only for a new attempt**. An UNKNOWN result stays bound to its original provider and idempotency key; status lookup or reconciliation must settle it before any new attempt. Route replacement is serialized with a PostgreSQL advisory transaction lock and unique scope/priority indexes.

Finance and SUPER_ADMIN may read and manage the registry. Changes require step-up and are audited without credential values. Connection tests are audited and limited per actor and provider. The fake test reports healthy without moving money.

## Consequences

No production electronic adapter exists yet. Health, webhook and reconciliation fields are operational status records; webhook and reconciliation flows remain in later payment tasks. Real payment attempts and provider switch policies still need their own persistence and lifecycle work.
