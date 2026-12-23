# Requirements

> Source: plan §1, §2, §5, §19, §20, §21, §23 and §25. Requirement IDs are used in [`requirements-traceability.md`](requirements-traceability.md). Where the plan is silent or contradictory, see [`technical-review.md`](technical-review.md). Items needing a decision reference `D-xxx`.

## MVP scope (plan §2.1)

One city at launch, configured as data (§2.3). Store types are **restaurants and groceries** at launch; other kinds follow as data (D-068, [`growth-plan.md`](growth-plan.md)). Couriers belong either to the **platform** or to a **store**. Payment is **cash** at launch, with an architecture ready for online payment.

### Functional requirements

| ID | Requirement | Plan | Notes |
|---|---|---|---|
| FR-01 | Customers register, log in, and manage their profile and addresses | §2.1.1, §5.1 | Identity design pending D-002 |
| FR-02 | Customers browse active restaurants and groceries within their city and service area | §2.1.2 | PostGIS point-in-area check |
| FR-03 | Admins and merchants manage merchants, stores (branches), hours and delivery areas | §2.1.3, §8.2 | Onboarding model pending D-022 |
| FR-04 | Merchants manage categories, products, options, prices and availability | §2.1.4, §8.3 | |
| FR-05 | Cart and checkout re-validate price, stock and delivery fee on the server | §2.1.5, §8.5 | D-003, D-011, D-016 |
| FR-06 | Cash payment, plus a provider-agnostic online payment architecture | §2.1.6, §15 | D-018 |
| FR-07 | Order states, merchant acceptance and preparation | §2.1.7, §10.1 | D-005, D-006, D-007 |
| FR-08 | Assignment to platform or store couriers | §2.1.8, §8.7 | D-008, D-014 |
| FR-09 | Delivery status updates and permissioned courier location | §2.1.9, §16 | D-023 |
| FR-10 | Merchant web dashboard and platform admin dashboard | §2.1.10, §18 | |
| FR-11 | Notifications that are persisted even when push fails | §2.1.11, §17 | |
| FR-12 | Event logging, financial settlements, audit log | §2.1.12, §8.9, §8.11 | D-011, D-012, D-013 |
| FR-13 | Automated tests covering the core flows | §2.1.13, §21 | |
| FR-14 | Customer cancellation within policy; support and dispute requests | §5.1 | D-007 |
| FR-15 | Courier availability, offers with atomic acceptance, pickup, delivery and failure reporting | §5.1, §19.2 | |
| FR-16 | Merchant staff roles with limited permissions | §5.1 | D-017 |
| FR-17 | Ratings after delivery; support tickets | §8.11 | Scope kept minimal |
| FR-18 | Admin manual dispatch and order intervention | §5.1 | |
| FR-19 | Cash reconciliation and settlement screens | §15.3 | |

### Explicitly out of MVP scope (plan §2.2)

- General parcel delivery or transport
- Pharmacies and regulated stores (changed on 2026-12-23: other kinds of store are in scope, and pharmacies are built but stay off until legal approval; D-068, D-069)
- An internal customer wallet
- Complex loyalty programmes or subscriptions
- AI dynamic pricing
- Microservices
- Kubernetes or multi-region deployment
- A full chat app (support starts as tickets)
- A full accounting system replacing the settlement ledger

Additional exclusions recommended by the review, awaiting approval:

- Weighed or variable-weight grocery items (D-015)
- Free-form item substitutions (D-015)
- Self-pickup orders
- Scheduled or pre-orders

These were not in the plan, so they are not added.

## Non-functional requirements

| ID | Requirement | Plan | Target / status |
|---|---|---|---|
| NFR-01 | PostgreSQL is the source of truth; realtime and push are not | §1, §12.1 | Architectural rule **[Implemented: outbox]** |
| NFR-02 | Clients are untrusted; the server decides price, role, payment and state | §1, §4.4 | Validation pipe rejects unknown fields **[Implemented]** |
| NFR-03 | Structured logs with request and correlation IDs, and PII redaction | §3, §23.1 | **[Implemented]** |
| NFR-04 | Reliable events (outbox) and idempotent consumers | §13 | **[Implemented]** |
| NFR-05 | Idempotent retries for create and transition endpoints | §11.1 | Service **[Implemented]**; HTTP wiring in Phase 4 |
| NFR-06 | Health and readiness checks, graceful shutdown | §22.5 | **[Implemented]** |
| NFR-07 | Versioned API with an OpenAPI contract; generated clients | §11.4 | Contract **[Implemented]**; clients planned |
| NFR-08 | Security: rate limiting, CORS, headers, CSRF for cookie sessions, size limits, no stack traces | §20.3 | Headers, CORS, limits and envelope **[Implemented]**; rate limiting and CSRF planned |
| NFR-09 | Pinned versions, lockfile, pinned images | §3.1 | **[Implemented]** |
| NFR-10 | Backups with tested restore; RPO/RTO defined | §23.2 | D-024 |
| NFR-11 | Performance | §23.1, §21.1 | **Proposed** (awaiting the owner; [load-testing.md](load-testing.md) uses them as default thresholds, unmeasured): API p95 < 300 ms for reads and < 600 ms for order creation at 20 orders/min sustained, with 200 concurrent courier location streams |
| NFR-12 | Availability | – | **Proposed:** 99.5% monthly during operating hours for the pilot. Single-region. |
| NFR-13 | Arabic-first UI with RTL; English secondary | §19.4 | Client apps |
| NFR-14 | Location data retention and privacy policy | §16.3, §26 | D-023 |
| NFR-15 | Accessibility and responsive layouts | §18, §19.4 | Client apps |

## Operational requirements for a real delivery business

The plan covers these only lightly. The review adds them as requirements; the policies themselves still need approval.

- Support procedures for cancellation, delivery failure, compensation and refunds (§25), with an admin queue and runbooks (T-OPS-008).
- Merchant availability controls: pause, busy mode, and temporary closure (TR-C04).
- Courier onboarding and verification, cash float limits, and remittance (D-012, D-022).
- Abuse prevention for cash orders (D-021).
- Daily financial reconciliation reports for the pilot (§24 Phase 10).
