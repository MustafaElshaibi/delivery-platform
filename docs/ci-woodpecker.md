# CI on the owner's server (Woodpecker)

The same checks as `.github/workflows/ci.yml` run on the owner's Woodpecker server for every pull request, every push to `main`, and by hand. Keep both in step. GitHub Actions was blocked by billing from 2026-12-06 and is on again since 2026-12-27, because runners are free for a public repository; whether Woodpecker stays is the owner's decision.

| Pipeline (`.woodpecker/`) | Checks | Starts after |
|---|---|---|
| `checks` | lint, format, types, unit tests (API and consoles), build, API contract, load scripts, dependency audit (report only) | – |
| `integration` | migrations, schema drift, HTTP and integration tests on real PostgreSQL, Redis and object storage | `checks` |
| `browser` | Playwright suites of both consoles, against their production builds | `checks` |
| `mobile` | Dart client, format, analysis and tests of the apps | – |
| `image` | every image builds (nothing is pushed), alert rules, deployment files, rights of the Redis and storage logins | `integration`, `browser` |

The Android build is not ported: it is too heavy for the server. The workflow that publishes images (`release-images.yml`) still needs GitHub Actions.

The pipelines do not read `.env.test.example`. A setting added there for the tests (such as the account limits of T-SEC-004) must also be added to `.woodpecker/*.yaml` and `ci.yml`; otherwise the tests run with the production default.

A pull request is checked with the pipeline files of its own branch: a branch made before these files reached `main` must merge `main` first.

## On the server

- The toolchain images are built there from `infrastructure/docker/ci/Dockerfile` and never pushed. After a change to that file, raise the tag there and in `.woodpecker/`, then rebuild. A new pnpm version alone does not need this: Corepack fetches the version in `package.json` in each step. Rebuilding saves that download.
- `image` runs its own Docker daemon and needs **Trusted → Security** for this repository. The repository is public, so anyone can open a pull request from a fork: **approval must be required for those**, because a privileged step can take over the server, and staging runs on it.
- Set `WOODPECKER_HOST` to the address people open. With `localhost` the links on GitHub do not work.
