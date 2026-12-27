import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

export type StorageStatus = components['schemas']['StorageStatusDto'];

/** Whether files can be kept and opened (T-WEB-021); the API needs `audit.read`. */
export const storageStatus = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ ok: true; value: StorageStatus } | { ok: false; error: ApiFailure }> => {
    try {
      return await withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/system/storage');
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, value: res.data.data };
      });
    } catch (error) {
      if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
      throw error;
    }
  },
);
