// Settings of a run. Everything comes from the environment; docs/load-testing.md lists it.
import { resolveTarget } from './target.js';

export const BASE_URL = resolveTarget(__ENV);
export const API = `${BASE_URL}/api/v1`;

const number = (name, fallback) => {
  const value = Number(__ENV[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0)
    throw new Error(`${name} must be a number of 0 or more`);
  return value;
};

export const PASSWORD = __ENV.LOAD_TEST_PASSWORD;
if (!PASSWORD) throw new Error('Set LOAD_TEST_PASSWORD (the one given to load:seed)');

export const DURATION = __ENV.DURATION || '5m';
/**
 * One per order of a run: a new customer may hold one active cash order (D-021), and an accepted
 * order stays active. For another run on the same database, seed and name a higher first customer.
 */
export const CUSTOMERS = number('LOAD_CUSTOMERS', 120);
export const FIRST_CUSTOMER = number('LOAD_FIRST_CUSTOMER', 0);
export const COURIERS = number('LOAD_COURIERS', 200);

// NFR-11 (docs/requirements.md) proposes these. They are NOT approved targets.
export const ORDERS_PER_MINUTE = number('ORDERS_PER_MINUTE', 20);
export const P95_READ_MS = number('P95_READ_MS', 300);
export const P95_ORDER_MS = number('P95_ORDER_MS', 600);
export const MAX_ERROR_RATE = number('MAX_ERROR_RATE', 0.01);

/** Seconds between two location reports of one courier. The server allows 6 per 15 s. */
export const LOCATION_INTERVAL_SECONDS = number('LOCATION_INTERVAL_SECONDS', 5);
/** What a courier does with an offer: decline, or accept and give the delivery back. */
export const OFFER_ACTION = __ENV.COURIER_OFFER_ACTION || 'decline';
if (!['decline', 'accept'].includes(OFFER_ACTION)) {
  throw new Error('COURIER_OFFER_ACTION is decline or accept');
}

/** The seed's branch and its surroundings (apps/api/src/cli/seed-load-test.ts). */
export const STORE_NAME = 'Load Test Kitchen';
export const LOCATION = { lat: 12.785, lng: 45.03 };

/** Needed only where several markets serve that point; load:seed prints it. */
export const MARKET_ID = __ENV.LOAD_MARKET_ID || '';
export const STORES_PATH =
  `/stores?lat=${LOCATION.lat}&lng=${LOCATION.lng}` + (MARKET_ID ? `&marketId=${MARKET_ID}` : '');

export const phone = (kind, index) =>
  `+967${kind === 'courier' ? '771' : '770'}${String(index + 1).padStart(6, '0')}`;
export const OWNER_EMAIL = 'load-owner@loadtest.example';
