import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { osrmAdapter } from './osrm.adapter.js';
import { photonAdapter } from './photon.adapter.js';

const A = { lat: 12.7855, lng: 45.0187 };
const B = { lat: 12.8, lng: 45.03 };

const osrmReply = (patch: object = {}) => ({
  code: 'Ok',
  routes: [
    {
      distance: 2534.6,
      duration: 301.4,
      geometry: '_p~iF~ps|U',
      legs: [
        {
          steps: [
            {
              name: 'شارع أروى',
              distance: 2534.6,
              duration: 301.4,
              maneuver: { type: 'depart', location: [45.0187, 12.7855] },
            },
            {
              name: '',
              distance: 0,
              duration: 0,
              maneuver: { type: 'arrive', modifier: 'left', location: [45.03, 12.8] },
            },
          ],
        },
      ],
    },
  ],
  waypoints: [{ distance: 4 }, { distance: 12 }],
  ...patch,
});

const feature = (properties: object, coordinates: unknown = [45.03, 12.78]) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates },
  properties,
});

describe('OSRM and Photon adapters (ADR-0052)', () => {
  let server: Server;
  let base: string;
  let asked: URL;
  let answer: { status: number; body: unknown };

  beforeAll(async () => {
    server = createServer((req, res) => {
      asked = new URL(req.url!, 'http://maps.test');
      res.writeHead(answer.status, { 'Content-Type': 'application/json' });
      res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(() => new Promise((done) => server.close(done)));

  it('asks OSRM longitude first and returns an unverified road distance with its steps', async () => {
    answer = { status: 200, body: osrmReply() };
    const route = await osrmAdapter.route(base, A, B);
    expect(asked.pathname).toBe('/route/v1/driving/45.018700,12.785500;45.030000,12.800000');
    expect(route).toEqual({
      distance: {
        kind: 'ROAD',
        meters: 2535,
        provider: 'osrm',
        verification: { status: 'UNVERIFIED', marketId: null, checkedAt: null },
      },
      durationSeconds: 301,
      polyline: '_p~iF~ps|U',
      steps: [
        {
          maneuver: 'depart',
          modifier: null,
          street: 'شارع أروى',
          at: A,
          meters: 2535,
          seconds: 301,
        },
        { maneuver: 'arrive', modifier: 'left', street: null, at: B, meters: 0, seconds: 0 },
      ],
    });
    expect(await osrmAdapter.estimate(base, A, B)).toEqual({ durationSeconds: 301 });
  });

  it('refuses a route that starts or ends far from the place, and malformed replies', async () => {
    const far = osrmReply({ waypoints: [{ distance: 4 }, { distance: 900 }] });
    for (const body of [
      far,
      osrmReply({ routes: [] }),
      {},
      '<html>',
      osrmReply({ routes: [{}] }),
    ]) {
      answer = { status: 200, body };
      await expect(osrmAdapter.route(base, A, B)).rejects.toThrow();
    }
    answer = { status: 400, body: { code: 'NoRoute' } };
    await expect(osrmAdapter.route(base, A, B)).rejects.toThrow('HTTP_400');
  });

  it('searches Photon near a point and inside a box, and says where each place is', async () => {
    const port = feature({ name: 'ميناء عدن', city: 'المعلا', state: 'عدن', osm_key: 'harbour' });
    answer = {
      status: 200,
      body: {
        features: [
          port,
          port, // the same place twice
          feature({ street: 'شارع أروى', housenumber: '4', city: 'عدن', state: 'عدن' }),
          feature({ name: 'كريتر', state: 'عدن', osm_key: 'place' }),
          feature({ name: 'شارع الملكة أروى', osm_key: 'highway' }),
          feature({ osm_key: 'building' }), // nothing to call it by
          feature({ name: 'broken' }, ['x', 1]),
        ],
      },
    };
    const found = await photonAdapter.geocode(base, 'ميناء & x', {
      language: 'ar',
      limit: 6,
      near: A,
      within: { west: 44.75, south: 12.7, east: 45.25, north: 13.05 },
    });
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      q: 'ميناء & x',
      lang: 'ar',
      limit: '6',
      lat: '12.7855',
      lon: '45.0187',
      bbox: '44.75,12.7,45.25,13.05',
    });
    expect(found.map((p) => [p.label, p.detail, p.kind])).toEqual([
      ['ميناء عدن', 'المعلا، عدن', 'PLACE'],
      ['شارع أروى 4', 'عدن', 'PLACE'],
      ['كريتر', 'عدن', 'AREA'],
      ['شارع الملكة أروى', null, 'STREET'],
    ]);
    expect(found[0]!.point).toEqual({ lat: 12.78, lng: 45.03 });
  });

  it('names a point, or says that nothing is known there', async () => {
    answer = { status: 200, body: { features: [feature({ name: 'Aden Mall', city: 'Aden' })] } };
    expect(await photonAdapter.reverseGeocode(base, A, 'en')).toMatchObject({ label: 'Aden Mall' });
    expect(asked.pathname).toBe('/reverse');
    answer = { status: 200, body: { features: [] } };
    expect(await photonAdapter.reverseGeocode(base, A, 'en')).toBeNull();
  });
});
