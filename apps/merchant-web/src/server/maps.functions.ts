import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/** Where a branch delivers, as shapes for a map (ADR-0053). Read-only: Operations set it. */
export const getCoverageMap = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid() }))
  .handler(async ({ data }) => {
    const result = await callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/coverage-map', { params: { path: data } }),
    );
    if (!result.ok) return result;
    // GeoJSON travels as a string: the server-function serializer cannot type arbitrary JSON.
    const areas = result.value.areas.map(({ boundary, ...area }) => ({
      ...area,
      boundaryJson: JSON.stringify(boundary),
    }));
    return { ok: true as const, value: { ...result.value, areas } };
  });

export const getMapTiles = createServerFn({ method: 'GET' }).handler(async () =>
  callApi((api) => api.GET('/api/v1/maps/tiles', { params: { query: {} } })),
);
