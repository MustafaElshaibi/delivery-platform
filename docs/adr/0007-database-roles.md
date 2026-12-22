# ADR-0007: Separate migration and runtime database roles; audit-log protection

- **Status:** Accepted
- **Date:** 2026-11-24 (session 2)

## Context

In session 1 the API connected as the database owner, which is a superuser locally. The audit log's append-only trigger was therefore no security boundary, for three reasons:

1. The owner can run `ALTER TABLE … DISABLE TRIGGER`.
2. Any session could set the `app.audit_retention_purge` flag and then delete rows.
3. The app could insert backdated rows, forging history or making rows old enough to purge.

## Decision

- **Two roles:**
  - The **migration role** (`MIGRATION_DATABASE_URL`) owns the schema and runs `prisma migrate`.
  - The **runtime login** (`DATABASE_URL`, `dp_app` locally) is a member of the NOLOGIN group role **`app_runtime`**. It owns nothing, so it cannot ALTER, DISABLE TRIGGER or DROP anything.
- **Grants** are made in migrations, to `app_runtime`:
  - Default privileges give it SELECT, INSERT, UPDATE and DELETE on new tables, plus sequence usage.
  - Append-only tables revoke what they must. `audit_logs` gives `app_runtime` only SELECT and INSERT.
  - PostgreSQL 15+ already denies CREATE on `public` to PUBLIC.
- **Audit log:**
  - A BEFORE INSERT trigger sets `occurred_at = now()`, so rows cannot be backdated.
  - The trigger still rejects UPDATE, DELETE and TRUNCATE as defence in depth.
  - The only deletion path is `purge_audit_log_batch(cutoff, limit)` (it replaced `purge_audit_logs` on 2026-12-22, ADR-0029). It is a SECURITY DEFINER function owned by the migration role, and it enforces a **365-day safety floor**, legal holds and an allow-list of actions.
- **Provisioning.** Locally, the Postgres init script creates `app_runtime` and `dp_app`; existing volumes are handled by a runbook command. In CI, a workflow step does the same. In production, provisioning creates the runtime login and grants it `app_runtime`. If the migration role lacks CREATEROLE, an administrator creates `app_runtime` first.
- **Tests connect as the runtime role,** so the suite proves the production privileges.

## Consequences

- One more secret per environment (two database credentials).
- A new append-only table must add explicit REVOKEs in its own migration.
- Superuser or owner access still bypasses everything, as in any database. Production must restrict who holds the migration credentials and keep database audit logging (`pgaudit` or the managed provider's equivalent) if required. These are part of the hardening task T-SEC-004.

## Evidence

`platform-data.int-spec.ts` runs as the runtime role and confirms that:

- UPDATE, DELETE, TRUNCATE and DISABLE TRIGGER are all denied;
- setting the purge flag manually has no effect;
- a backdated insert is re-stamped with the current time;
- the purge function rejects cutoffs inside the 365-day floor.
