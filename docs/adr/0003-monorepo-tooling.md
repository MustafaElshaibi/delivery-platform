# ADR-0003: Monorepo tooling without Turborepo (for now)

- **Status:** Accepted (reversible)
- **Date:** 2026-11-24
- **Related:** plan §3 and §7, TR-A24

## Context

The repository tree in plan §7 shows a `turbo.json`, but Turborepo does not appear in the approved stack table in §3. Today the monorepo holds one TypeScript app plus a contract package.

## Decision

- Use plain pnpm workspaces. Root scripts call `pnpm -r <script>` or `pnpm --filter <pkg> <script>`.
- Add Turborepo when there are at least three TypeScript apps (the API plus the two web apps) and CI build time justifies remote caching.
- Flutter apps use Dart tooling (`flutter`/`dart`, with Melos optional, per plan §7). pnpm does not manage them. **Session 18:** a Dart pub workspace, without Melos ([ADR-0013](0013-mobile-workspace-and-dart-client.md)).

## Consequences

- There is one tool fewer to learn and operate, at the cost of no build caching for now.
- Adding Turborepo later is additive. Root scripts become `turbo run …`.
