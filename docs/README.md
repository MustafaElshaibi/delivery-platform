# Documentation index

Status markers used across these docs: **[Implemented]** means verified in code and tests. **[Planned]** means designed but not built. **[Pending D-xxx]** means it waits on an owner decision in [`open-decisions.md`](open-decisions.md).

## Start here

| Document | Purpose |
|---|---|
| [`technical-review.md`](technical-review.md) | Review of the approved plan: 42 findings with severity, scenarios, recommendations |
| [`gap-analysis.md`](gap-analysis.md) | What the code does and does not yet do against the session-28 decisions, with task IDs |
| [`open-decisions.md`](open-decisions.md) | Owner decisions, approved and still open (`D-xxx`), plus decisions already taken (ADRs) |
| [`requirements.md`](requirements.md) | Functional and non-functional requirements, MVP scope and exclusions |
| [`requirements-traceability.md`](requirements-traceability.md) | Plan §25 acceptance criteria and requirements mapped to tasks and evidence |
| [`risks.md`](risks.md) | Risk register |
| [`growth-plan.md`](growth-plan.md) | Phase 11: every kind of store, search, store applications, offers; order of work and open questions |
| [`scheduled-orders-proposal.md`](scheduled-orders-proposal.md) | Proposal, not approved: rules for orders for a later time (T-ORDER-011) and the decisions D-100 to D-116 |

## Design

| Document | Covers (the prompt's requested file names) |
|---|---|
| [`architecture.md`](architecture.md) | `architecture.md`: processes, module catalogue (responsibilities, ownership, contracts, events), dependencies |
| [`database-erd.md`](database-erd.md) | `database-erd.md`: conventions, implemented tables, planned ERD, integrity rules |
| [`business-rules.md`](business-rules.md) | `business-rules.md`: rules and invariants, labelled PLAN / PROPOSED |
| [`order-lifecycle.md`](order-lifecycle.md) | `order-lifecycle.md`: order and payment state machines, cancellation matrix |
| [`delivery-lifecycle.md`](delivery-lifecycle.md) | `delivery-lifecycle.md`: dispatch, offers, atomic assignment, failure, reassignment |
| [`api-contracts.md`](api-contracts.md) | `api-contracts.md`: endpoint index, error codes, idempotency |
| [`realtime-events.md`](realtime-events.md) | `realtime-events.md`: Socket.IO auth, rooms, events, reconnection |
| [`identity-and-access.md`](identity-and-access.md) | `authentication.md` and `authorization.md`: sessions, tokens, OTP, roles, access matrix |
| [`pricing-and-inventory.md`](pricing-and-inventory.md) | `pricing.md` and `inventory.md`: money, quotes, fees, stock and reservations |
| [`payments-and-settlements.md`](payments-and-settlements.md) | `payments.md` and `settlements.md`: providers, webhooks, refunds, ledger, cash, settlements |
| [`payment-lifecycle.md`](payment-lifecycle.md) | Online payment design (ADR-0036): obligation and attempts, Stripe Checkout, webhook inbox, refunds, reconciliation, online posting matrix, implementation slices |
| [`settlement-lifecycle.md`](settlement-lifecycle.md) | Posting-rule registry, non-online posting matrix, settlement statements, payouts and collections, tables and constraints, what each slice built (ADR-0038) |
| [`accounting-review-package.md`](accounting-review-package.md) | Development chart, existing and proposed postings, worked scenarios and open accounting decisions |
| [`accounting-review-step-6-tax.md`](accounting-review-step-6-tax.md) | Draft, not approved: tax and documents, and the questions for the accountant, owner and lawyer (step 6 of the accounting review) |
| [`integrations.md`](integrations.md) | `integrations.md` and `notifications.md`: provider research, adapters, notification pipeline, failure plans (versioned message templates: [ADR-0037](adr/0037-notification-templates.md); push and device tokens: [ADR-0039](adr/0039-push-notifications-and-device-tokens.md)) |
| [`maps-and-geography.md`](maps-and-geography.md) | Map policy and capability ports, attribution, straight-line and road distance provenance |
| [`maps.md`](maps.md) | Our own map, routes and place search: build, host, switch on, design, update, licences, route check (ADR-0045, ADR-0053) |
| [`background-jobs.md`](background-jobs.md) | `background-jobs.md`: outbox, BullMQ, scheduled work |
| [`client-apps.md`](client-apps.md) | `frontend-architecture.md` and `mobile-architecture.md` |
| [`design-system.md`](design-system.md) | Tokens, components, preview page, design rules, comparison with talabat |
| [`authorization.md`](authorization.md) | Ownership rules, the route coverage matrix and known gaps (T-SEC-001) |
| [`security.md`](security.md) | `security.md`: implemented controls, threat model, privacy and retention |
| [`security-review.md`](security-review.md) | OWASP ASVS 5.0 level 2 self-review, open findings and the secret scan (not a certification) |
| [`logging.md`](logging.md) | Log inventory and security events |
| [`field-access.md`](field-access.md) | Who reads and writes each personal or secret field (T-SEC-004) |
| [`cryptography.md`](cryptography.md) | Key management policy and cryptographic inventory |
| [`data-protection.md`](data-protection.md) | Data classification and what each level requires |
| [retention.md](retention.md) | Data retention, legal holds and purge runs |
| [`testing.md`](testing.md) | `testing.md`: strategy, layers, plan §21.2 critical-test status |
| [`ci-woodpecker.md`](ci-woodpecker.md) | CI pipelines on the owner's Woodpecker server: what runs, when, and what the server needs |
| [`deployment.md`](deployment.md) | `deployment.md` and [`observability.md`](observability.md): environments, topology, release, monitoring, backups |
| [`load-testing.md`](load-testing.md) | k6 load scripts (T-OPS-007): how to run and read them; smoke run only, no load test yet |

Related topics are combined into one file where separate files would duplicate each other, as the brief allowed.

## Records

- [`adr/`](adr/): architecture decision records (0001–0046)
- [`runbooks/`](runbooks/): operational procedures
  - [`local-development.md`](runbooks/local-development.md): run the API, worker, consoles and demo data on a PC; read development verification codes
  - [`mobile-apps-on-phone.md`](runbooks/mobile-apps-on-phone.md): build the customer and courier apps and test them on an Android phone (USB or Wi-Fi)
  - [`support-procedures.md`](runbooks/support-procedures.md): step by step for support and finance staff
  - [`deploy-vps.md`](runbooks/deploy-vps.md): deploy on a VPS
  - [`backup-and-restore.md`](runbooks/backup-and-restore.md): backups, restore and the drill
  - [`payment-reconciliation.md`](runbooks/payment-reconciliation.md): unconfirmed payments and refunds, escalated cases
  - [`key-rotation.md`](runbooks/key-rotation.md): rotate the encryption keys
  - [`outbox-and-queues.md`](runbooks/outbox-and-queues.md): background jobs and the outbox
- [`sessions/`](sessions/): per-session handover notes (read the newest first)
