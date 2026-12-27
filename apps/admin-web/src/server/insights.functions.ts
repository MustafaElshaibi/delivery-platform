import type { components } from '@dp/api-client';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { call } from './call';

export type InsightsSales = components['schemas']['InsightsSalesDto'];
export type InsightsDelivery = components['schemas']['InsightsDeliveryDto'];

const question = z.object({
  marketId: z.uuid(),
  cityId: z.uuid().optional(),
  storeId: z.uuid().optional(),
  days: z.number().int().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

/** Business figures of a market (T-WEB-020). The API enforces `insights.read` and the period. */
export const insightsSales = createServerFn({ method: 'GET' })
  .validator(question)
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/insights/sales', { params: { query: data } })),
  );

export const insightsDelivery = createServerFn({ method: 'GET' })
  .validator(question)
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/insights/delivery', { params: { query: data } })),
  );
