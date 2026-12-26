import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const HERE = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
const OFF = { provider: null, enabled: false, attribution: null, cacheTtlSeconds: null };

/**
 * ADR-0052: road routes, place search and the live dispatch map, on the real API and PostgreSQL.
 * A small server stands in for OSRM and Photon; their real replies are checked in the adapters.
 */
describe('Live map, routes and place search (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let env: AppEnv;
  let maps: Server;
  let up = true;
  let asked: string[] = [];
  let ops: Auth;
  let shop: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  let courier: Awaited<ReturnType<ReturnType<typeof marketplace>['courier']>>;
  let order: Awaited<ReturnType<ReturnType<typeof ordering>['placeOrder']>>;
  let deliveryId: string;
  const http = () => world.http();
  const POLICY = '/api/v1/admin/policies/maps.providers/scopes/PLATFORM';

  async function setProviders(change: object | null) {
    const admin = await world.superAdmin();
    const view = (await http().get(POLICY).set(admin).expect(200)).body.data;
    const on = (provider: string) => ({ ...OFF, provider, enabled: true, attribution: 'OSM' });
    const value = change && {
      tiles: { ...OFF, urlTemplate: null },
      geocoding: on('photon'),
      reverseGeocoding: on('photon'),
      routing: on('osrm'),
      travelTime: OFF,
      ...change,
    };
    await http()
      .put(POLICY)
      .set(admin)
      .send({ value, reason: 'Map test', expectedRevision: view.revision })
      .expect(200);
  }

  const act = (action: string) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(courier.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);
  const route = (auth: Auth, id = deliveryId, body: object = HERE) =>
    http().post(`/api/v1/courier/deliveries/${id}/route`).set(auth).send(body);
  const live = async (marketId = shop.geo.marketId) =>
    (await http().get(`/api/v1/admin/dispatch-map?marketId=${marketId}`).set(ops).expect(200)).body
      .data;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    env = app.get<AppEnv>(APP_ENV);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    maps = createServer((req, res) => {
      asked.push(decodeURIComponent(req.url!));
      res.writeHead(up ? 200 : 500, { 'Content-Type': 'application/json' });
      const location = [CRATER.lng, CRATER.lat];
      res.end(
        JSON.stringify(
          req.url!.startsWith('/route')
            ? {
                code: 'Ok',
                waypoints: [{ distance: 1 }, { distance: 1 }],
                routes: [
                  {
                    distance: 950,
                    duration: 120,
                    geometry: 'abcd',
                    legs: [
                      {
                        steps: [
                          {
                            name: 'Queen Arwa',
                            distance: 950,
                            duration: 120,
                            maneuver: { type: 'depart', location },
                          },
                        ],
                      },
                    ],
                  },
                ],
              }
            : {
                features: [
                  {
                    geometry: { coordinates: location },
                    properties: { name: 'كريتر', osm_key: 'place' },
                  },
                ],
              },
        ),
      );
    });
    await new Promise<void>((done) => maps.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(maps.address() as AddressInfo).port}`;
    Object.assign(env, { MAPS_OSRM_URL: base, MAPS_PHOTON_URL: base });

    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    await setProviders({});
    shop = await orders.pricedShop(ops);
    courier = await world.courier(ops, shop.geo.cityId, { online: true, location: HERE });
    order = await orders.placeOrder(shop.shop, shop.productId);
    await orders.merchant(shop.shop.owner, order.orderId, 'accept').expect(200);
    deliveryId = (await prisma.delivery.findFirstOrThrow({ where: { orderId: order.orderId } })).id;
  });

  beforeEach(() => {
    up = true;
    asked = [];
  });

  afterAll(async () => {
    await setProviders(null);
    maps.close();
    await app.close();
  });

  it('finds places for signed-in people only, and validates the query', async () => {
    const search = (q: string, auth?: Auth) => {
      const r = http().get(`/api/v1/maps/search?${q}`);
      return auth ? r.set(auth) : r;
    };
    await search('q=Crater').expect(401);
    const found = await search('q=Crater&lat=12.78&lng=45.03&language=en', order.customer.auth);
    expect(found.body.data).toEqual({
      available: true,
      places: [{ ...CRATER, label: 'كريتر', detail: null, kind: 'AREA' }],
      attribution: 'OSM',
    });
    expect(asked[0]).toContain('lang=en');
    for (const bad of [
      'q=a',
      'q=Crater&lat=12.78',
      'q=Crater&lat=99&lng=45',
      'q=Crater&limit=50',
    ]) {
      await search(bad, order.customer.auth).expect(400);
    }
    const named = await http()
      .get('/api/v1/maps/reverse?lat=12.78&lng=45.03')
      .set(order.customer.auth)
      .expect(200);
    expect(named.body.data.places).toHaveLength(1);
    up = false;
    expect((await search('q=Crater', order.customer.auth).expect(200)).body.data).toEqual({
      available: false,
      places: [],
      attribution: null,
    });
  });

  it('shows the market to Operations: a free courier and an unassigned delivery', async () => {
    await app.get(DispatchService).startDue(deliveryId);
    const view = await live();
    expect(view.couriers).toEqual([
      expect.objectContaining({
        courierId: courier.userId,
        state: 'OFFERED',
        deliveryId: null,
        stale: false,
        position: expect.objectContaining(HERE),
      }),
    ]);
    expect(view.deliveries).toHaveLength(1);
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(view.deliveries[0]).toMatchObject({
      deliveryId,
      status: 'SEARCHING',
      courierId: null,
      pickup: { lat: d.pickupLat, lng: d.pickupLng },
      dropoffArea: {
        lat: Number(d.dropoffLat.toFixed(3)),
        lng: Number(d.dropoffLng.toFixed(3)),
      },
    });
    // The list is polled: no exact address in it.
    expect(view.deliveries[0].dropoff).toBeUndefined();

    const places = (
      await http()
        .get(`/api/v1/admin/dispatch-map/places?marketId=${shop.geo.marketId}`)
        .set(ops)
        .expect(200)
    ).body.data;
    expect(places.areas[0].boundary.type).toBe('MultiPolygon');
    expect(places.stores.map((s: { id: string }) => s.id)).toContain(shop.shop.storeId);

    // Another market sees none of it.
    expect(await live(randomUUID())).toMatchObject({ couriers: [], deliveries: [] });
  });

  it('is closed to Support, and an opened delivery is audited', async () => {
    const support = await world.staff('SUPPORT');
    for (const path of ['', '/places', `/deliveries/${deliveryId}`]) {
      await http()
        .get(`/api/v1/admin/dispatch-map${path}?marketId=${shop.geo.marketId}`)
        .set(support)
        .expect(403);
    }
    const detail = (
      await http().get(`/api/v1/admin/dispatch-map/deliveries/${deliveryId}`).set(ops).expect(200)
    ).body.data;
    expect(detail).toMatchObject({ courierId: null, route: { distanceMeters: 950 } });
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.map_viewed', resourceId: deliveryId },
      }),
    ).toBe(1);
    await http().get(`/api/v1/admin/dispatch-map/deliveries/${randomUUID()}`).set(ops).expect(404);
  });

  it('leads the courier to the store, then to the customer, and nobody else', async () => {
    await route(courier.auth).expect(404); // offered, not accepted
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);

    const toStore = (await route(courier.auth).expect(200)).body.data;
    expect(toStore).toMatchObject({
      target: 'STORE',
      route: { distanceMeters: 950, durationSeconds: 120, polyline: 'abcd', attribution: 'OSM' },
    });
    expect(toStore.route.steps).toHaveLength(1);
    const other = await world.courier(ops, shop.geo.cityId, { online: true, location: HERE });
    await route(other.auth).expect(404);
    await route(order.customer.auth).expect(403);
    await route(courier.auth, deliveryId, { lat: 100, lng: 45 }).expect(400);
    expect((await live()).couriers).toContainEqual(
      expect.objectContaining({ courierId: courier.userId, state: 'BUSY', deliveryId }),
    );

    await orders.merchant(shop.shop.owner, order.orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.shop.owner, order.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) await act(step);
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect((await route(courier.auth).expect(200)).body.data).toMatchObject({
      target: 'CUSTOMER',
      destination: { lat: d.dropoffLat, lng: d.dropoffLng },
    });
  });

  it('gives the customer the road from the rounded position, and no steps', async () => {
    await prisma.courierLocation.update({
      where: { courierId: courier.userId },
      data: {
        latitude: 12.7812345,
        longitude: 45.0371234,
        recordedAt: new Date(),
        receivedAt: new Date(),
      },
    });
    const track = async () =>
      (
        await http()
          .get(`/api/v1/orders/${order.orderId}/tracking`)
          .set(order.customer.auth)
          .expect(200)
      ).body.data;
    const view = await track();
    expect(view).toMatchObject({ state: 'ON_THE_WAY', vehicleType: 'MOTORCYCLE' });
    expect(view.route).toEqual({
      distanceMeters: 950,
      durationSeconds: 120,
      polyline: 'abcd',
      attribution: 'OSM',
    });
    expect(asked.at(-1)).toContain('45.037100,12.781200;');

    // On foot: the road is right, the time would not be.
    await prisma.courierProfile.update({
      where: { userId: courier.userId },
      data: { vehicleType: 'ON_FOOT' },
    });
    expect((await track()).route.durationSeconds).toBeNull();

    // The position does not depend on the routing server.
    up = false;
    expect(await track()).toMatchObject({ state: 'ON_THE_WAY', route: null });
    expect((await route(courier.auth).expect(200)).body.data.route).toBeNull();
    up = true;
    await setProviders({ routing: OFF });
    asked = [];
    expect((await track()).route).toBeNull();
    expect(asked).toEqual([]);
  });

  it('draws where a branch delivers for its own merchant and for Operations', async () => {
    const path = `stores/${shop.shop.storeId}/coverage-map`;
    const mine = (await http().get(`/api/v1/merchant/${path}`).set(shop.shop.owner).expect(200))
      .body.data;
    expect(mine).toMatchObject({ storeId: shop.shop.storeId, maxDistanceMeters: null });
    expect(mine.areas).toEqual([
      expect.objectContaining({ served: true, active: true, boundary: expect.any(Object) }),
    ]);
    await http()
      .put(`/api/v1/admin/stores/${shop.shop.storeId}/coverage`)
      .set(ops)
      .send({ mode: 'CITY_WIDE', excludedAreaIds: [mine.areas[0].id], reason: 'map test' })
      .expect(200);
    const after = (await http().get(`/api/v1/admin/${path}`).set(ops).expect(200)).body.data;
    expect(after.areas[0].served).toBe(false);

    const stranger = await orders.pricedShop(ops);
    await http().get(`/api/v1/merchant/${path}`).set(stranger.shop.owner).expect(404);
  });
});
