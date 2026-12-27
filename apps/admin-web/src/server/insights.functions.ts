import type { components } from '@dp/api-client';
import { createServerFn } from '@tanstack/react-start';
import { insightsAsk } from '../lib/insights';
import { call } from './call';

/** Business figures of a market (T-WEB-020). The API checks `insights.read` and the period. */
export type InsightsSales = components['schemas']['InsightsSalesDto'];
export type InsightsDelivery = components['schemas']['InsightsDeliveryDto'];

export const insightsSales = createServerFn({ method: 'GET' })
  .validator(insightsAsk)
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/insights/sales', { params: { query: data } })),
  );

export const insightsDelivery = createServerFn({ method: 'GET' })
  .validator(insightsAsk)
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/insights/delivery', { params: { query: data } })),
  );
