# Risk register

> Full analysis is in [`technical-review.md`](technical-review.md) section B. This register tracks owners and status. Likelihood (L) and impact (I) are rated H, M or L.

| ID | Risk | L | I | Mitigation | Owner | Status |
|---|---|---|---|---|---|---|
| R-01 | No online payment provider with a usable API and webhooks in Yemen (TR-B02) | H | M | Cash-only launch; provider port; commercial research (T-INT-001) | Product owner | Open |
| R-02 | Split rial regime and exchange-rate volatility (TR-B01) | H | H | Per-city currency; launch city decision D-004; no cross-city sums | Product owner | Open |
| R-03 | SMS/OTP deliverability around 80–87% (TR-B03) | H | M | Not the sole login path; pilot two aggregators; WhatsApp or operator routes | Product owner + Eng | Open |
| R-04 | Cash handling errors or fraud by couriers (§26.1) | M | H | Cash-in-hand caps; daily reconciliation; audit; discrepancy approvals (D-012) | Ops/Finance | Open |
| R-05 | Poor address and geocoding quality (TR-B04) | H | M | Map pin plus landmark text plus phone; courier call flow | Product | Open |
| R-06 | Unreliable connectivity for couriers and customers (§26.1) | H | M | Idempotent actions, REST resync, offline buffering of location | Eng | Designed |
| R-07 | Identity decision delayed, blocking all UIs (TR-A02) | M | H | D-002 Option A approved and implemented (ADR-0006) | Product owner | Closed |
| R-08 | Financial rules undefined before settlements (TR-A14) | M | H | Snapshot settlement inputs from Phase 4; accountant review | Product owner | Open |
| R-09 | Scope creep before the core flow works (§26.1) | M | H | MVP scope locked in `requirements.md`; changes go through `open-decisions.md` | Product owner | Ongoing |
| R-10 | Too much technology for a small team (§26.1) | M | M | Modular monolith; no Turborepo, Kubernetes or microservices; provider fakes | Eng | Ongoing |
| R-11 | ESM Jest relies on experimental Node VM modules (ADR-0002) | L | M | Fallback to NestJS 11 (CommonJS) documented; tests pinned | Eng | Accepted |
| R-12 | Hosting under sanctions or compliance constraints for Yemen-linked accounts (D-026) | M | H | Evaluate providers early; keep the infrastructure portable (Docker, plain PostgreSQL) | Product owner | Open |
| R-13 | GPS data held without a retention policy (§26.1) | M | M | D-023 retention jobs | Eng | Open |
| R-14 | Lost Redis data loses business timers (TR-B05) | L | H | Database-backed `expires_at` plus sweepers; AOF | Eng | Designed |
| R-16 | Per-IP auth rate limit groups many users under one IP: everyone behind the reverse proxy if `TRUST_PROXY_HOPS` is wrong, and many customers behind mobile-carrier CGNAT (common in Yemen). Legitimate users could be blocked for 5 min. | H | M | Set `TRUST_PROXY_HOPS` correctly per deployment (checked in the T-OPS-005 checklist). Tune `AUTH_RATE_LIMIT_PER_MINUTE` from pilot data. Recommended next step (no approval needed): key the auth bucket on IP + normalised identifier, since account-level protection already lives in PostgreSQL. | Eng | Open |
| R-15 | Large Docker image slows deploys (see `deployment.md`) | M | L | Prune peer-installed Prisma CLI (T-FOUND-012 follow-up) | Eng | Open |
