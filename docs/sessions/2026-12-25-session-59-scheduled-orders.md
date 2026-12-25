# Session 59 (2026-12-25): rules proposal for orders for a later time (T-ORDER-011)

Documentation only. No code, schema, API or approved rule changed.

## What changed

- New: [`scheduled-orders-proposal.md`](../scheduled-orders-proposal.md): walk-through, options and recommendations, failure cases, fit with the existing states, first version and build steps, and a list the owner can answer.
- [`open-decisions.md`](../open-decisions.md): D-100 to D-116, all open.
- [`README.md`](../README.md): link to the proposal.

## Found while checking today's behaviour (not fixed)

- The 3-minute store reminder of D-006 is saved on the order and in the `order.placed` payload; nothing was found that sends it.
- A store is alerted to a new order only by an open merchant web page.
- The admin alert for slow preparation in `order-lifecycle.md` §9 was not found in the code.
- The `order-lifecycle.md` header (online path not built; staff cancel refuses online orders) no longer matches the code.
- Pausing, closing or a closure does not affect orders already placed.

## Checks

`pnpm format:check` (see the report). Prettier ignores `*.md` (`.prettierignore`), so it does not inspect these files; no other check applies to documentation.

## Not verified

- Behaviour was checked by reading the code, not by running it.
- Legal and accounting points are listed as questions; none is answered.
