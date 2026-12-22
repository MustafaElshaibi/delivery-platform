# Load testing (T-OPS-007)

k6 scripts in [`load/`](../load) for a **disposable staging server**. No load test has been run: there is no staging server, and k6 was not available where they were written. What has been checked is below.

## Safety

- `BASE_URL` is required. A server other than this machine must be named again in `LOAD_ALLOW_HOST`.
- Hosts in `PRODUCTION_HOSTS` (`load/lib/target.js`) and in `LOAD_FORBIDDEN_HOSTS` are refused, with their subdomains. **No production domain exists yet: add it to `PRODUCTION_HOSTS` when it is chosen.**
- Cash orders only. No payment provider is called; keep online payment off on the target.
- The run creates real orders and deliveries. Destroy or restore the database afterwards.

## What runs

| Scenario | Load (default) | Calls |
|---|---|---|
| `browse` | 5 per second | store list, store, products |
| `order` | 20 per minute | cart, quote, cash order with an `Idempotency-Key`, the same request again |
| `merchant` | one user, every 2 s | lists placed orders and accepts them |
| `location` | 200 couriers, each every 5 s | location report |
| `offers` | 200 couriers, each every 10 s | current offer; declines it, or accepts and releases it |
| `status` | 5 per second | order list, order, status history |

## Targets

NFR-11 ([requirements.md](requirements.md)) proposes: p95 below **300 ms** for reads and **600 ms** for order creation, at **20 orders per minute** with **200 courier location streams**. **The owner has not approved these.** The 1 % error rate, the browse and status rates and the location threshold (same as reads) are this document's own assumptions. All are parameters.

## Prepare the server

1. A staging deployment like production ([deploy-vps.md](runbooks/deploy-vps.md)), with the worker running, `NODE_ENV=staging` and `ADMIN_MFA_REQUIRED=true`.
2. Migrations, `db:seed` and `admin:bootstrap`, then from a built checkout pointing at that database (in the API image: `node dist/cli/seed-load-test.js`):

   ```sh
   SEED_ALLOW_STAGING=true LOAD_TEST_PASSWORD='<long passphrase>' pnpm --filter @dp/api load:seed
   ```

   It creates the branch `Load Test Kitchen`, its owner, 120 customers and 200 couriers (`LOAD_CUSTOMERS`, `LOAD_COURIERS`), and prints `LOAD_MARKET_ID`. Keep the password out of files and the shell history.
3. **Rate limits.** All virtual users come from one address. For the test window only, raise these in the staging API's environment and restart it, then restore them:

   | Variable | Default | For a run |
   |---|---|---|
   | `RATE_LIMIT_PER_MINUTE` | 300 | 100000 |
   | `AUTH_RATE_LIMIT_PER_MINUTE` | 10 | 2000 (setup signs every account in) |

   The per-courier location limit (6 per 15 s) stays: the default interval is within it. Nothing in the code changes, and production keeps its limits.

## Run

```sh
BASE_URL=https://api.staging.example LOAD_ALLOW_HOST=api.staging.example \
LOAD_TEST_PASSWORD='<long passphrase>' k6 run load/main.js
```

| Variable | Default | |
|---|---|---|
| `DURATION` | `5m` | |
| `SCENARIOS` | all | comma-separated names from the table |
| `ORDERS_PER_MINUTE` | 20 | |
| `BROWSE_PER_SECOND`, `STATUS_PER_SECOND` | 5 | |
| `LOAD_CUSTOMERS`, `LOAD_COURIERS` | 120, 200 | as seeded |
| `LOAD_FIRST_CUSTOMER` | 0 | see below |
| `LOAD_MARKET_ID` | none | needed when several markets serve the branch's location |
| `LOCATION_INTERVAL_SECONDS`, `OFFER_POLL_SECONDS` | 5, 10 | |
| `COURIER_OFFER_ACTION` | `decline` | or `accept` (then release) |
| `P95_READ_MS`, `P95_ORDER_MS`, `MAX_ERROR_RATE` | 300, 600, 0.01 | thresholds |

**One customer per order.** A new customer may hold one active cash order (D-021), and accepted orders stay active. A run therefore needs at least `ORDERS_PER_MINUTE × minutes + 1` customers, and the script refuses fewer. For another run on the same database, seed again with a higher `LOAD_FIRST_CUSTOMER` and pass the same value to k6, or restore the database.

Start small (`SCENARIOS=browse DURATION=1m`), then add scenarios. Run k6 on another machine than the server.

## Watch

The dashboard and alerts of [deploy/monitoring](../deploy/monitoring/README.md), if installed: request rate and p95 by route, 5xx, database pool waiting and query latency, queue age (`delivery-dispatch`, `integration-events`), outbox age. On the host: CPU, memory, disk and `docker stats`; container limits are in `deploy/compose.yaml`.

## Read the result

- k6 exits non-zero when a threshold fails. Read `http_req_duration` by `kind` (`read`, `order`, `location`), then by the `name` tag (`--out json` or `--summary-mode=full`).
- `dropped_iterations` above 0: the arrival rate was not reached; either the server or the load machine is too slow, so the other numbers understate the problem.
- `checks` below the threshold: look at which call failed. `429` means a rate limit was not raised; `CASH_ORDER_LIMIT` means customers were reused.
- Sign-in during setup is slow by design (password hashing) and is not part of any threshold except the error rate.
- Record the commit, the server size, the parameters and the result.

## What is checked, and what is unproven

- `pnpm load:check` (also in CI): the target guard is tested and the scripts parse. It runs no k6.
- Once, by hand, the script functions were called one or two times each from Node, with a small stand-in for the k6 modules, against a local API and worker on a test database: sign-in, browse, address, cart, quote, order and replay, accept, location, status, offer accept. Offer decline was not exercised; the release call was corrected afterwards and only its request shape re-checked.
- **Unproven:** that k6 runs these files, the scenario settings, the thresholds, every performance number, token renewal in a long run, and the server under any load. Realtime (Socket.IO) connections are not loaded at all.
