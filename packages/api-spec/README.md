# api-spec

`openapi.json` is the generated OpenAPI 3 contract of the NestJS API. It is the single source for the generated TypeScript client (`packages/api-client-ts`, planned) and the Dart client used by the Flutter apps (planned).

- **Do not edit by hand.** Regenerate with `pnpm openapi:export` after any API change and commit the result. CI fails if the committed file is stale.
- This is a plain directory rather than a pnpm workspace package, because it has no dependencies. pnpm 12.30.1 omits dependency-less workspace packages from the lockfile and then rejects `--frozen-lockfile`.
