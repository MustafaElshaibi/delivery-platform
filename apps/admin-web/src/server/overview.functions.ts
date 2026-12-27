import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';

/** The work waiting for this person and the week's orders (T-WEB-018). Counts only. */
export const getOverview = createServerFn({ method: 'GET' }).handler(async () => {
  try {
    return await withApi(async (api) => {
      const res = await api.GET('/api/v1/admin/overview');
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
});
