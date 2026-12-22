// Wassel load test (T-OPS-007). Run against a disposable staging server only: it creates orders.
// How to run and read it: docs/load-testing.md.
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { call, login } from './lib/api.js';
import {
  COURIERS,
  CUSTOMERS,
  DURATION,
  FIRST_CUSTOMER,
  LOCATION,
  LOCATION_INTERVAL_SECONDS,
  MARKET_ID,
  MAX_ERROR_RATE,
  OFFER_ACTION,
  ORDERS_PER_MINUTE,
  OWNER_EMAIL,
  P95_ORDER_MS,
  P95_READ_MS,
  phone,
  STORE_NAME,
  STORES_PATH,
} from './lib/config.js';

/** MAX_VUS caps the virtual users of each scenario, for a smoke run. */
const capped = (vus) => Math.min(vus, Number(__ENV.MAX_VUS || vus));

const rate = (perSecond, exec_, vus) => ({
  executor: 'constant-arrival-rate',
  exec: exec_,
  rate: Math.max(1, Math.round(perSecond * 60)),
  timeUnit: '1m',
  duration: DURATION,
  preAllocatedVUs: capped(vus),
  maxVUs: capped(vus),
});

const ALL = {
  browse: rate(Number(__ENV.BROWSE_PER_SECOND || 5), 'browse', 20),
  order: rate(ORDERS_PER_MINUTE / 60, 'order', 10),
  status: rate(Number(__ENV.STATUS_PER_SECOND || 5), 'status', 20),
  merchant: { executor: 'constant-vus', exec: 'merchant', vus: 1, duration: DURATION },
  location: rate(COURIERS / LOCATION_INTERVAL_SECONDS, 'location', 50),
  offers: rate(COURIERS / Number(__ENV.OFFER_POLL_SECONDS || 10), 'offers', 30),
};

const selected = (__ENV.SCENARIOS || Object.keys(ALL).join(','))
  .split(',')
  .map((name) => name.trim());
for (const name of selected) {
  if (!ALL[name]) throw new Error(`Unknown scenario ${name}: ${Object.keys(ALL).join(', ')}`);
}

// Every order needs its own customer (see CUSTOMERS in lib/config.js).
const minutes = [...DURATION.matchAll(/(\d+)(h|m|s)/g)].reduce(
  (sum, [, n, unit]) => sum + Number(n) * { h: 60, m: 1, s: 1 / 60 }[unit],
  0,
);
const orders = Math.ceil(ORDERS_PER_MINUTE * minutes) + 1;
if (selected.includes('order') && !(minutes > 0 && CUSTOMERS >= orders)) {
  throw new Error(
    `This run places about ${orders} orders: seed and set LOAD_CUSTOMERS of at least that`,
  );
}

export const options = {
  scenarios: Object.fromEntries(selected.map((name) => [name, ALL[name]])),
  setupTimeout: '5m',
  thresholds: {
    'http_req_duration{kind:read}': [`p(95)<${P95_READ_MS}`],
    'http_req_duration{kind:order}': [`p(95)<${P95_ORDER_MS}`],
    // Location reports have no target of their own yet: reported, judged like reads.
    'http_req_duration{kind:location}': [`p(95)<${P95_READ_MS}`],
    http_req_failed: [`rate<${MAX_ERROR_RATE}`],
    checks: [`rate>${1 - MAX_ERROR_RATE}`],
    // The arrival rate was not reached: the server or the load generator could not keep up.
    dropped_iterations: ['count<1'],
  },
};

const account = (identifier, clientType) => {
  const a = { identifier, clientType };
  return { ...a, token: login(a) };
};

/** Signs every seeded account in once and finds the seeded branch. */
export function setup() {
  const many = (count, first, kind, clientType) =>
    Array.from({ length: count }, (_, i) => account(phone(kind, first + i), clientType));
  const customers = many(CUSTOMERS, FIRST_CUSTOMER, 'customer', 'CUSTOMER_APP');
  const couriers = many(COURIERS, 0, 'courier', 'COURIER_APP');
  const owner = account(OWNER_EMAIL, 'MERCHANT_WEB');

  const stores = call(customers[0], 'GET', STORES_PATH, {
    name: 'GET /stores',
  });
  const store = stores && stores.data.find((s) => s.name === STORE_NAME);
  if (!store) throw new Error(`${STORE_NAME} is not listed: run load:seed on this server`);
  const products = call(customers[0], 'GET', `/stores/${store.id}/products`, {
    name: 'GET /stores/:id/products',
  });
  if (!products || products.data.length === 0) throw new Error('The seeded branch has no products');

  for (const courier of couriers) {
    call(courier, 'PUT', '/courier/me/availability', {
      name: 'PUT /courier/me/availability',
      kind: 'setup',
      body: { available: true },
    });
  }
  for (const customer of customers) {
    const saved = call(customer, 'GET', '/me/addresses', { name: 'GET /me/addresses' });
    let address = saved && saved.data[0];
    if (!address) {
      const created = call(customer, 'POST', '/me/addresses', {
        name: 'POST /me/addresses',
        kind: 'setup',
        body: {
          label: 'Load',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Load test address',
          location: LOCATION,
          ...(MARKET_ID ? { marketId: MARKET_ID } : {}),
        },
      });
      if (!created) throw new Error('An address could not be created');
      address = created.data;
    }
    customer.addressId = address.id;
  }
  return {
    customers,
    couriers,
    owner,
    storeId: store.id,
    productIds: products.data.map((p) => p.id),
  };
}

const at = (list, index) => list[index % list.length];
const next = () => exec.scenario.iterationInTest;

export function browse(data) {
  const customer = at(data.customers, next());
  call(customer, 'GET', STORES_PATH, { name: 'GET /stores' });
  call(customer, 'GET', `/stores/${data.storeId}`, { name: 'GET /stores/:id' });
  call(customer, 'GET', `/stores/${data.storeId}/products`, { name: 'GET /stores/:id/products' });
}

/** Cart, quote and one cash order, then the same request again with the same key. */
export function order(data) {
  const i = next();
  const customer = at(data.customers, i);
  const item = call(customer, 'POST', '/cart/items', {
    name: 'POST /cart/items',
    kind: 'cart',
    body: {
      storeId: data.storeId,
      productId: at(data.productIds, i),
      quantity: 1,
      replaceCart: true,
    },
  });
  if (!item) return;
  const quote = call(customer, 'POST', '/checkout/quote', {
    name: 'POST /checkout/quote',
    kind: 'order',
    body: { addressId: customer.addressId, paymentMethod: 'CASH' },
  });
  if (!quote) return;
  const request = {
    name: 'POST /orders',
    kind: 'order',
    // Cash only: a load test never starts an online payment.
    body: { quoteId: quote.data.quoteId, addressId: customer.addressId, paymentMethod: 'CASH' },
    headers: { 'Idempotency-Key': `load-${__ENV.LOAD_RUN_ID || 'run'}-${Date.now()}-${i}` },
  };
  const placed = call(customer, 'POST', '/orders', request);
  if (!placed) return;
  const replay = call(customer, 'POST', '/orders', { ...request, name: 'POST /orders (replay)' });
  check(replay, {
    'a repeated key returns the same order': (r) => r && r.data.id === placed.data.id,
  });
}

export function status(data) {
  const customer = at(data.customers, next());
  const orders = call(customer, 'GET', '/orders', { name: 'GET /orders' });
  if (!orders || orders.data.length === 0) return;
  const id = orders.data[0].id;
  call(customer, 'GET', `/orders/${id}`, { name: 'GET /orders/:id' });
  call(customer, 'GET', `/orders/${id}/status-history`, { name: 'GET /orders/:id/status-history' });
}

export function merchant(data) {
  const waiting = call(
    data.owner,
    'GET',
    `/merchant/orders?storeId=${data.storeId}&status=PLACED`,
    {
      name: 'GET /merchant/orders',
    },
  );
  for (const placed of (waiting && waiting.data) || []) {
    call(data.owner, 'POST', `/merchant/orders/${placed.id}/accept`, {
      name: 'POST /merchant/orders/:id/accept',
      kind: 'order',
      body: {},
      headers: { 'Idempotency-Key': `load-accept-${placed.id}` },
      // 409: it expired or was cancelled since the list was read.
      expect: [200, 409],
    });
  }
  sleep(2);
}

export function location(data) {
  const i = next();
  // A few metres of movement, so that a report differs from the one before.
  const drift = () => (Math.random() - 0.5) * 0.002;
  call(at(data.couriers, i), 'POST', '/courier/me/location', {
    name: 'POST /courier/me/location',
    kind: 'location',
    body: {
      lat: LOCATION.lat + drift(),
      lng: LOCATION.lng + drift(),
      recordedAt: new Date().toISOString(),
    },
  });
}

export function offers(data) {
  const courier = at(data.couriers, next());
  const current = call(courier, 'GET', '/courier/offers/current', {
    name: 'GET /courier/offers/current',
  });
  const offer = current && current.data;
  if (!offer) return;
  if (OFFER_ACTION === 'decline') {
    call(courier, 'POST', `/courier/offers/${offer.offerId}/decline`, {
      name: 'POST /courier/offers/:id/decline',
      kind: 'offer',
      body: {},
      expect: [200, 409],
    });
    return;
  }
  const accepted = call(courier, 'POST', `/courier/offers/${offer.offerId}/accept`, {
    name: 'POST /courier/offers/:id/accept',
    kind: 'offer',
    headers: { 'Idempotency-Key': `load-offer-${offer.offerId}` },
    expect: [200, 409],
  });
  if (!accepted || accepted.status !== 200) return;
  call(courier, 'POST', `/courier/deliveries/${offer.deliveryId}/release`, {
    name: 'POST /courier/deliveries/:id/release',
    kind: 'offer',
    body: { reason: 'Load test' },
    headers: { 'Idempotency-Key': `load-release-${offer.offerId}` },
    expect: [200, 409],
  });
}
