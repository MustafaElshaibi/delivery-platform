# ADR-0001: Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-11-24

## Context

The project will run across many sessions, involving several AI assistants and human developers. The approved plan (§27) requires every decision to be documented and traceable, and it requires that the original plan itself never be modified.

## Decision

- Significant technical decisions are recorded as short ADRs in `docs/adr/NNNN-title.md`, using the sections Context, Decision, Consequences and Status.
- Decisions that need the product owner's approval live in `docs/open-decisions.md` (`D-xxx`). An ADR is written once such a decision is approved.
- An ADR is never edited after it is accepted, apart from changing its status. A later ADR supersedes it instead.

## Consequences

- There is a little overhead per decision.
- Any session can rebuild the reasoning behind the code without needing the conversation history.
