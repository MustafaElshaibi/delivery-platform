import { z } from 'zod';
import type { MapPoint, Route, RouteStep, TravelTime } from '../domain/map-ports.js';
import { getJson, MapServiceError } from './map-http.js';

/**
 * Our own OSRM server, HTTP API v1 (ADR-0052). Its replies are checked like any other input. A
 * distance is UNVERIFIED until somebody has checked the roads of the market (D-020), so no price
 * can use it.
 */

const amount = z.number().min(0);
const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const summary = z.object({ distance: amount, duration: amount });
const reply = <T extends z.ZodType>(route: T) =>
  z.object({
    code: z.string(),
    routes: z.array(route).min(1),
    waypoints: z.array(z.object({ distance: amount })).length(2),
  });
const fullReply = reply(
  summary.extend({
    geometry: z.string().min(1),
    legs: z.array(
      z.object({
        steps: z.array(
          summary.extend({
            name: z.string().default(''),
            maneuver: z.object({
              type: z.string(),
              modifier: z.string().optional(),
              location: position,
            }),
          }),
        ),
      }),
    ),
  }),
);

/**
 * OSRM moves both ends to the nearest road, however far that is. Farther than this, the map does
 * not know the place and the route would lead somewhere else.
 */
const MAX_SNAP_METERS = 500;

// Six decimals are about 10 cm; OSRM wants longitude first.
const at = (p: MapPoint) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`;

function assertNear(waypoints: { distance: number }[]) {
  if (waypoints.some((w) => w.distance > MAX_SNAP_METERS)) {
    throw new MapServiceError('FAR_FROM_ROAD');
  }
}

export const osrmAdapter = {
  async route(base: string, origin: MapPoint, destination: MapPoint): Promise<Route> {
    const body = fullReply.parse(
      await getJson(base, `/route/v1/driving/${at(origin)};${at(destination)}`, {
        overview: 'full',
        geometries: 'polyline',
        steps: 'true',
      }),
    );
    assertNear(body.waypoints);
    const route = body.routes[0]!;
    return {
      distance: {
        kind: 'ROAD',
        meters: Math.round(route.distance),
        provider: 'osrm',
        verification: { status: 'UNVERIFIED', marketId: null, checkedAt: null },
      },
      durationSeconds: Math.round(route.duration),
      polyline: route.geometry,
      steps: route.legs.flatMap((leg) =>
        leg.steps.map((s): RouteStep => ({
          maneuver: s.maneuver.type,
          modifier: s.maneuver.modifier ?? null,
          street: s.name.trim() || null,
          at: { lat: s.maneuver.location[1], lng: s.maneuver.location[0] },
          meters: Math.round(s.distance),
          seconds: Math.round(s.duration),
        })),
      ),
    };
  },

  async estimate(base: string, origin: MapPoint, destination: MapPoint): Promise<TravelTime> {
    const body = reply(summary).parse(
      await getJson(base, `/route/v1/driving/${at(origin)};${at(destination)}`, {
        overview: 'false',
      }),
    );
    assertNear(body.waypoints);
    return { durationSeconds: Math.round(body.routes[0]!.duration) };
  },
};
