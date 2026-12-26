/**
 * `pnpm mobile:integration`: the real customer and courier apps (Flutter `integration_test`, Linux
 * desktop under xvfb) against the real API, worker, PostgreSQL and Redis of this checkout's test
 * configuration (.env.test). See docs/testing.md "Mobile integration tests".
 *
 * The database, administrator, buckets and seed data come from the browser suites' own set-up.
 * This script adds what a journey cannot do from inside the app: it plays the store, Operations
 * and the SMS inbox behind a small control server on 127.0.0.1, and a proxy in front of the API.
 * It stops only the processes it started.
 */
import './resolve-ts.mjs';

import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import type pg from 'pg';
import { ApiProxy } from './proxy.ts';

const API_PORT = Number(process.env.MOBILE_API_PORT ?? 5430);
const PROXY_PORT = Number(process.env.MOBILE_PROXY_PORT ?? 5431);
const CONTROL_PORT = Number(process.env.MOBILE_CONTROL_PORT ?? 5433);
/** One `flutter test` run, build included. */
const RUN_TIMEOUT_MS = Number(process.env.MOBILE_RUN_TIMEOUT_MS ?? 15 * 60_000);
/** `customer`, `courier`, `delivery`; all by default. */
const ONLY = process.env.MOBILE_ONLY?.split(',');

const root = resolve(import.meta.dirname, '../..');
const apiRoot = join(root, 'apps/api');
const artifacts = join(root, 'test-results/mobile-integration');
const workspace = join(
  process.env.MOBILE_INTEGRATION_DIR ?? tmpdir(),
  `wassel-mobile-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`,
);

// Read by the web suites' env.ts when it is imported.
process.env.E2E_API_PORT = String(API_PORT);
const { apiTestEnv } = await import('../../apps/merchant-web/tests/e2e/env.ts');
const merchantSetup = await import('../../apps/merchant-web/tests/e2e/global-setup.ts');
const { adminToken } = await import('../../apps/merchant-web/tests/e2e/admin-session.ts');
const seed = await import('../../apps/admin-web/tests/e2e/delivery-seed.ts');

const { Redis } = createRequire(join(apiRoot, 'package.json'))('ioredis') as {
  Redis: new (url: string) => { get(key: string): Promise<string | null>; disconnect(): void };
};
const { Client: PgClient } = createRequire(join(apiRoot, 'package.json'))('pg') as {
  Client: typeof pg.Client;
};

const children = new Set<ChildProcess>();
const cleanups: (() => Promise<void> | void)[] = [];

function start(
  name: string,
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string },
): ChildProcess {
  const log = createWriteStream(join(artifacts, `${name}.log`), { flags: 'a' });
  // Its own process group: stopping it also stops what it started (flutter, the app).
  const child = spawn(command, args, { ...options, detached: true, stdio: 'pipe' });
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

const exited = (child: ChildProcess) =>
  new Promise<number>((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done(child.exitCode ?? 1);
    child.once('exit', (code) => done(code ?? 1));
  });

async function stop(child: ChildProcess): Promise<void> {
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, name);
    } catch {
      // Already gone.
    }
  };
  if (child.exitCode === null && child.signalCode === null) {
    signal('SIGTERM');
    const timer = setTimeout(() => signal('SIGKILL'), 10_000);
    await exited(child);
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitUntil<T>(what: string, probe: () => Promise<T | undefined>, ms = 30_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await probe().catch(() => undefined);
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(250);
  }
}

const say = (line: string) => process.stdout.write(`${line}\n`);

// ---- the stack ----

let api: ChildProcess | undefined;
let apiEnv: NodeJS.ProcessEnv = {};
const proxy = new ApiProxy(PROXY_PORT, API_PORT);

/** Starts the API, replacing the one that runs. */
async function startApi(overrides: Record<string, string> = {}): Promise<void> {
  if (api) await stopApi();
  api = start('api', process.execPath, ['dist/main.js'], {
    cwd: apiRoot,
    env: { ...apiEnv, ...overrides },
  });
  const started = api;
  await waitUntil(
    'the API (see api.log)',
    async () => {
      if (started.exitCode !== null) throw new Error('exited');
      const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/health/ready`);
      return res.ok ? true : undefined;
    },
    60_000,
  );
  await proxy.start();
}

async function stopApi(): Promise<void> {
  await proxy.stop();
  if (api) await stop(api);
  api = undefined;
}

// ---- seeding ----

interface Seed {
  branch: Awaited<ReturnType<typeof seed.seedDeliveryBranch>>;
  product: { name: string; option: string };
  couriers: Record<'delivery' | 'session', { userId: string; phone: string; password: string }>;
}

async function prepare(): Promise<Seed> {
  // Markets of earlier runs cover the same point; the app would ask which one is meant.
  await seed.withDb((db: pg.Client) =>
    db.query(`UPDATE markets SET status = 'INACTIVE' WHERE name = 'Aden (delivery e2e)'`),
  );
  const token = await adminToken();
  seed.setSeedToken(token);
  const branch = await seed.seedDeliveryBranch();
  const owner = branch.ownerToken;
  const categories = await seed.api<{ id: string }[]>(
    'GET',
    `/merchant/stores/${branch.storeId}/catalog`,
    undefined,
    owner,
  );
  const product = { name: 'Chicken shawarma', option: 'Garlic sauce' };
  await seed.api(
    'POST',
    `/merchant/stores/${branch.storeId}/products`,
    {
      categoryId: categories[0]!.id,
      name: product.name,
      priceMinor: '200000',
      optionGroups: [
        {
          name: 'Sauce',
          minSelect: 1,
          maxSelect: 1,
          options: [{ name: product.option, priceMinor: '10000' }, { name: 'No sauce' }],
        },
      ],
    },
    owner,
  );
  // D-025: the handover of this market's cash orders needs the customer's code.
  await seed.api(
    'PUT',
    `/admin/policies/delivery.pin_cash_threshold/scopes/MARKET?subjectId=${branch.marketId}`,
    {
      value: { atOrAbove: { amountMinor: '100', currency: 'YER' } },
      reason: 'Mobile integration: PIN handover',
      expectedRevision: 0,
    },
    token,
  );
  const couriers = {} as Seed['couriers'];
  for (const name of ['delivery', 'session'] as const) {
    couriers[name] = await seed.courierApplicant(branch.cityId);
    await seed.api(
      'POST',
      `/admin/couriers/${couriers[name].userId}/approve`,
      { reason: 'Mobile integration' },
      token,
    );
  }
  return { branch, product, couriers };
}

// ---- the control server ----

const signals = new Map<string, unknown>();
let aborted = false;

type Args = Record<string, string>;

function operations(data: Seed): Record<string, (args: Args) => Promise<unknown>> {
  const redis = new Redis(apiEnv.REDIS_URL!);
  cleanups.push(() => redis.disconnect());
  let grocery: Seed['branch'] | undefined;
  let laterShop: Seed['branch'] | undefined;
  return {
    seed: async () => ({
      storeName: data.branch.storeName,
      productName: data.product.name,
      optionName: data.product.option,
      couriers: data.couriers,
    }),
    newPhone: async () => ({ phone: await seed.unusedPhone() }),
    /** A customer with a confirmed phone and an address next to the store. */
    customer: async () => {
      const account = await seed.verifiedAccount('Mobile Customer');
      await seed.api(
        'POST',
        '/me/addresses',
        {
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Near the old market, blue door',
          location: { lat: 12.7824, lng: 45.0367 },
          marketId: data.branch.marketId,
        },
        account.token,
      );
      return { phone: account.phone, password: account.password };
    },
    /**
     * A grocery in a market of its own (so the other journeys' home pages stay as they are),
     * with "ask me first" enabled, and a customer's cash order of two units from it.
     */
    askMeOrder: async () => {
      const token = await adminToken();
      seed.setSeedToken(token);
      grocery = await seed.seedDeliveryBranch('GROCERY');
      await seed.api(
        'PUT',
        `/admin/policies/ordering.amendments/scopes/MARKET?subjectId=${grocery.marketId}`,
        {
          value: { responseSeconds: 600, onExpiry: 'CANCEL' },
          reason: 'Mobile integration: changed order',
          expectedRevision: 0,
        },
        token,
      );
      // A grocery counts its stock.
      const stock = await seed.api<{ itemId: string; productId: string }[]>(
        'GET',
        `/merchant/stores/${grocery.storeId}/inventory`,
        undefined,
        grocery.ownerToken,
      );
      const { itemId } = stock.find((row) => row.productId === grocery!.productId)!;
      await seed.api(
        'POST',
        `/merchant/stores/${grocery.storeId}/inventory/${itemId}/adjust`,
        { onHand: 10, reason: 'Mobile integration' },
        grocery.ownerToken,
      );
      const account = await seed.verifiedAccount('Mobile Customer');
      const address = await seed.api<{ id: string }>(
        'POST',
        '/me/addresses',
        {
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Near the old market, blue door',
          location: { lat: 12.7824, lng: 45.0367 },
          marketId: grocery.marketId,
        },
        account.token,
      );
      await seed.api(
        'POST',
        '/cart/items',
        { storeId: grocery.storeId, productId: grocery.productId, quantity: 2 },
        account.token,
      );
      const quote = await seed.api<{ quoteId: string }>(
        'POST',
        '/checkout/quote',
        { addressId: address.id, paymentMethod: 'CASH' },
        account.token,
      );
      const order = await seed.api<{ id: string }>(
        'POST',
        '/orders',
        {
          quoteId: quote.quoteId,
          addressId: address.id,
          paymentMethod: 'CASH',
          missingItemsPolicy: 'ASK_ME',
        },
        account.token,
        { 'Idempotency-Key': randomUUID() },
      );
      return { phone: account.phone, password: account.password, orderId: order.id };
    },
    /** The store has one unit less than ordered. */
    reportMissing: async ({ orderId }) => {
      const view = await seed.api<{ items: { orderItemId: string }[] }>(
        'GET',
        `/merchant/orders/${orderId}`,
        undefined,
        grocery!.ownerToken,
      );
      await seed.api(
        'POST',
        `/merchant/orders/${orderId}/unavailable-items`,
        {
          expectedStatus: 'PLACED',
          items: [{ orderItemId: view.items[0]!.orderItemId, unavailableQuantity: 1 }],
        },
        grocery!.ownerToken,
        { 'Idempotency-Key': randomUUID() },
      );
      return {};
    },
    /** The store accepts the changed order; answers what it now sees. */
    storeAccepts: async ({ orderId }) => {
      await seed.merchantAction(grocery!, orderId!, 'accept', 'PLACED');
      return seed.api(
        'GET',
        `/merchant/orders/${orderId}`,
        undefined,
        grocery!.ownerToken,
      ) as Promise<{ status: string; payableMinor: string; confirmedPayableMinor: string }>;
    },
    /**
     * A restaurant in a market of its own that takes orders for later, and a customer with the
     * completed order a cash order for later asks for (D-111).
     */
    laterStore: async () => {
      const token = await adminToken();
      seed.setSeedToken(token);
      laterShop = await seed.seedDeliveryBranch();
      const { marketId, storeId, ownerToken } = laterShop;
      await seed.api(
        'PUT',
        `/admin/policies/order.scheduled/scopes/MARKET?subjectId=${marketId}`,
        {
          value: {
            enabled: true,
            daysAhead: 3,
            windowMinutes: 60,
            minNoticeMinutes: 120,
            answerMinutes: 30,
            minAnswerMinutes: 10,
            travelAllowanceMinutes: 30,
            cancelDeadlineMinutes: 120,
            completedOrdersForCash: 1,
            newOpenOrders: 1,
            establishedOpenOrders: 2,
            defaultOrdersPerWindow: 5,
          },
          reason: 'Mobile integration: orders for later',
          expectedRevision: 0,
        },
        token,
      );
      const types = await seed.api<{ id: string; code: string }[]>(
        'GET',
        '/admin/store-types',
        undefined,
        token,
      );
      const restaurant = types.find((type) => type.code === 'RESTAURANT')!;
      await seed.api(
        'PUT',
        `/admin/store-types/${restaurant.id}/markets/${marketId}/later-orders`,
        { allowed: true },
        token,
      );
      await seed.api(
        'PUT',
        `/merchant/stores/${storeId}/later-orders`,
        { enabled: true },
        ownerToken,
      );
      const account = await seed.verifiedAccount('Mobile Customer');
      const address = await seed.api<{ id: string }>(
        'POST',
        '/me/addresses',
        {
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Near the old market, blue door',
          location: { lat: 12.7824, lng: 45.0367 },
          marketId,
        },
        account.token,
      );
      await seed.api(
        'POST',
        '/cart/items',
        { storeId, productId: laterShop.productId, quantity: 1 },
        account.token,
      );
      const quote = await seed.api<{ quoteId: string }>(
        'POST',
        '/checkout/quote',
        { addressId: address.id, paymentMethod: 'CASH' },
        account.token,
      );
      const earlier = await seed.api<{ id: string }>(
        'POST',
        '/orders',
        { quoteId: quote.quoteId, addressId: address.id, paymentMethod: 'CASH' },
        account.token,
        { 'Idempotency-Key': randomUUID() },
      );
      // Delivered in the past, as the API's own tests arrange it: the database owner, in this
      // test database only.
      const owner = new PgClient({ connectionString: apiEnv.MIGRATION_DATABASE_URL });
      await owner.connect();
      try {
        await owner.query("SET session_replication_role = 'replica'");
        await owner.query(
          `UPDATE orders SET status = 'COMPLETED', closed_at = now() WHERE id = $1`,
          [earlier.id],
        );
      } finally {
        await owner.end();
      }
      const found = await seed.withDb((db: pg.Client) =>
        db.query<{ name: string }>('SELECT name FROM products WHERE id = $1', [
          laterShop!.productId,
        ]),
      );
      return {
        phone: account.phone,
        password: account.password,
        storeName: laterShop.storeName,
        productName: found.rows[0]!.name,
      };
    },
    laterAccepts: async ({ orderId }) => {
      await seed.merchantAction(laterShop!, orderId!, 'accept', 'PLACED');
      return {};
    },
    /** The SMS inbox: the code the development sender holds for this phone. */
    otp: async ({ phone }) => {
      const code = await waitUntil(`the code sent to ${phone}`, async () => {
        const found = await seed.withDb((db: pg.Client) =>
          db.query<{ id: string }>(
            `SELECT id FROM verification_challenges WHERE target = $1 AND consumed_at IS NULL
              ORDER BY created_at DESC LIMIT 1`,
            [phone],
          ),
        );
        const id = found.rows[0]?.id;
        return id ? ((await redis.get(`dev:otp:${id}`)) ?? undefined) : undefined;
      });
      return { code };
    },
    /** The store's side of an order. */
    merchant: async ({ orderId }) => {
      await seed.merchantAction(data.branch, orderId!, 'accept', 'PLACED');
      await seed.merchantAction(data.branch, orderId!, 'start-preparing', 'ACCEPTED');
      await seed.merchantAction(data.branch, orderId!, 'ready', 'PREPARING');
      return {};
    },
    orders: async ({ phone }) => {
      const found = await seed.withDb((db: pg.Client) =>
        db.query<{ id: string; status: string }>(
          `SELECT o.id, o.status FROM orders o JOIN users u ON u.id = o.customer_id
            WHERE u.phone = $1 ORDER BY o.created_at`,
          [phone],
        ),
      );
      return { orders: found.rows };
    },
    /** "Sign out other devices", from a second device of the same customer. */
    endOtherSessions: async ({ phone, password }) => {
      const login = await seed.api<{ accessToken: string }>('POST', '/auth/login', {
        identifier: phone,
        password,
        clientType: 'CUSTOMER_APP',
      });
      const sessions = await seed.api<{ id: string; current: boolean }[]>(
        'GET',
        '/me/sessions',
        undefined,
        login.accessToken,
      );
      for (const session of sessions.filter((s) => !s.current)) {
        const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/me/sessions/${session.id}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${login.accessToken}` },
        });
        if (!res.ok) throw new Error(`ending a session answered ${res.status}`);
      }
      return {};
    },
    /** Operations suspends the courier (D-022: courier sessions end at once). */
    suspendCourier: async ({ userId }) => {
      await seed.api(
        'POST',
        `/admin/couriers/${userId}/suspend`,
        { reason: 'Mobile integration' },
        await adminToken(),
      );
      return {};
    },
    stopApi: async () => (await stopApi(), {}),
    startApi: async ({ accessTokenTtl }) => {
      await startApi(accessTokenTtl ? { ACCESS_TOKEN_TTL_SECONDS: accessTokenTtl } : {});
      return {};
    },
    loseNext: async ({ requestLine }) => (proxy.loseNext(requestLine!), {}),
    lost: async () => ({ count: proxy.lost }),
    signal: async ({ name, value }) => (signals.set(name!, value ?? ''), {}),
    /** Waits a while for the other app's signal; the caller asks again while `pending`. */
    wait: async ({ name }) => {
      for (let i = 0; i < 40; i++) {
        if (aborted) throw new Error('the other app failed');
        if (signals.has(name!)) return { value: signals.get(name!) };
        await sleep(250);
      }
      return { pending: true };
    },
  };
}

async function startControl(data: Seed): Promise<void> {
  const ops = operations(data);
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const name = req.url!.slice(1);
      const run = async () => {
        const op = ops[name];
        if (!op) throw new Error(`no operation ${name}`);
        return op(JSON.parse(Buffer.concat(chunks).toString() || '{}') as Args);
      };
      run().then(
        (body) => res.end(JSON.stringify(body)),
        (error: Error) => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: `${name}: ${error.message}` }));
        },
      );
    });
  });
  // The journeys keep one connection. Node would close it after 5 idle seconds, and a call sent at
  // that moment fails with a broken pipe.
  server.keepAliveTimeout = 0;
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(CONTROL_PORT, '127.0.0.1', done);
  });
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
}

// ---- the apps ----

/**
 * A copy of the Dart workspace, outside the repository, with a Linux folder added to each app:
 * the apps ship for Android and iOS only, and the worktree stays without one.
 */
function prepareWorkspace(): void {
  const skip = new Set(['build', '.dart_tool', 'android', 'ios', 'linux', 'node_modules']);
  const copy = (path: string) => {
    const target = join(workspace, path);
    rmSync(join(target, 'lib'), { recursive: true, force: true });
    cpSync(join(root, path), target, {
      recursive: true,
      filter: (source) =>
        !relative(root, source)
          .split(sep)
          .some((part) => skip.has(part)),
    });
  };
  mkdirSync(workspace, { recursive: true });
  for (const path of [
    'pubspec.yaml',
    'pubspec.lock',
    'packages/api-client-dart',
    'packages/mobile-core',
    'packages/api-spec',
    'apps/customer-mobile',
    'apps/courier-mobile',
  ]) {
    copy(path);
  }
  const flutter = (cwd: string, command: string, ...args: string[]) =>
    execFileSync(command, args, { cwd: join(workspace, cwd), stdio: 'pipe', timeout: 600_000 });
  flutter('.', 'flutter', 'pub', 'get', '--enforce-lockfile');
  flutter('packages/api-client-dart', 'dart', 'run', 'swagger_parser');
  for (const app of ['apps/customer-mobile', 'apps/courier-mobile']) {
    if (!existsSync(join(workspace, app, 'linux'))) {
      flutter(app, 'flutter', 'create', '--platforms=linux', '--no-pub', '.');
    }
  }
}

function journeys(app: 'customer' | 'courier', file: string): ChildProcess {
  say(`> ${app}: integration_test/${file}`);
  return start(
    `${app}-${file.replace('_test.dart', '')}`,
    'xvfb-run',
    [
      '-a',
      'flutter',
      'test',
      `integration_test/${file}`,
      '-d',
      'linux',
      '--reporter=expanded',
      `--dart-define=API_BASE_URL=http://127.0.0.1:${PROXY_PORT}`,
      `--dart-define=CONTROL_URL=http://127.0.0.1:${CONTROL_PORT}`,
      `--dart-define=ARTIFACTS=${artifacts}`,
    ],
    { cwd: join(workspace, `apps/${app}-mobile`), env: process.env },
  );
}

async function finished(label: string, child: ChildProcess): Promise<boolean> {
  const timer = setTimeout(() => {
    console.error(`${label}: no result after ${RUN_TIMEOUT_MS / 60_000} min, stopping it`);
    void stop(child);
  }, RUN_TIMEOUT_MS);
  const code = await exited(child);
  clearTimeout(timer);
  say(`${code === 0 ? 'passed' : 'FAILED'}: ${label}`);
  if (code !== 0) aborted = true;
  return code === 0;
}

async function runJourneys(): Promise<boolean> {
  const wanted = (name: string) => !ONLY || ONLY.includes(name);
  const results: boolean[] = [];
  if (wanted('delivery')) {
    // Two apps at once, as two people. The courier starts first and is online before the
    // customer's app is built, so the two builds do not run together.
    const courier = journeys('courier', 'delivery_test.dart');
    const courierDone = finished('courier delivers', courier);
    await waitUntil(
      'the courier to be online',
      async () => (signals.has('courier-online') || aborted ? true : undefined),
      RUN_TIMEOUT_MS,
    );
    if (!aborted) {
      const ordered = await finished('customer orders', journeys('customer', 'delivery_test.dart'));
      results.push(ordered);
      // Nothing left to deliver: do not let the courier wait out its timeout.
      if (!ordered) await stop(courier);
    }
    results.push(await courierDone);
  }
  for (const app of ['customer', 'courier'] as const) {
    if (!wanted(app)) continue;
    aborted = false;
    await startApi(); // as the run began, whatever a failed journey left behind
    results.push(await finished(`${app} journeys`, journeys(app, 'app_test.dart')));
  }
  return results.every(Boolean);
}

// ---- main ----

let tornDown: Promise<void> | undefined;
function teardown(): Promise<void> {
  return (tornDown ??= (async () => {
    await proxy.stop();
    await Promise.all([...children].map(stop));
    for (const cleanup of cleanups.reverse()) await cleanup();
  })());
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void teardown().finally(() => process.exit(1)));
}

let passed = false;
try {
  rmSync(artifacts, { recursive: true, force: true });
  mkdirSync(artifacts, { recursive: true });
  if (process.env.MOBILE_SKIP_BUILD !== 'true') {
    say('> building the API');
    execFileSync('pnpm', ['--filter', '@dp/api', 'build'], { cwd: root, stdio: 'inherit' });
  }
  say('> preparing the Linux copy of the apps');
  prepareWorkspace();

  // One signing key for the run, so a restarted API still knows the sessions it issued.
  const secrets = execFileSync(process.execPath, ['dist/cli/generate-secrets.js'], {
    cwd: apiRoot,
    encoding: 'utf8',
  });
  const jwt = Object.fromEntries(
    secrets
      .split('\n')
      .filter((line) => line.startsWith('JWT_'))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  apiEnv = { ...process.env, ...apiTestEnv(), ...jwt, ACCESS_TOKEN_TTL_SECONDS: '3600' };

  say('> starting the API, then the worker');
  await startApi();
  cleanups.push(await merchantSetup.default()); // lock, clean, administrator, buckets
  start('worker', process.execPath, ['dist/worker.main.js'], { cwd: apiRoot, env: apiEnv });
  say('> seeding the market, store and couriers');
  await startControl(await prepare());
  passed = await runJourneys();
} catch (error) {
  console.error(error);
} finally {
  await teardown();
}
say(
  passed
    ? 'Mobile integration journeys passed.'
    : `Mobile integration journeys FAILED. Logs, screenshots and screen texts: ${artifacts}`,
);
process.exit(passed ? 0 : 1);
