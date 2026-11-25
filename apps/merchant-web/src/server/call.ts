import type { ApiClient } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import {
  anonymousApi,
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/** What every server function returns: the API's data, or its stable error code and message. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };

/** The shape openapi-fetch resolves to (data on success, error envelope otherwise). */
interface Fetched<D> {
  data?: D;
  error?: unknown;
  response: Response;
}

/** Converts "no session" into a navigation to /login for protected server functions. */
async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

/**
 * Runs one API call as the signed-in member and unwraps the `{ data }` envelope. A 401 drops the
 * cookie and sends the browser to /login; every other failure is returned as a Result so the page
 * can show the API's message. The BFF never decides permissions: the API checks membership,
 * branch scope and capability on each call.
 */
export function callApi<T>(
  call: (api: ApiClient) => Promise<Fetched<{ data: T }>>,
): Promise<Result<T>> {
  return authenticated(() =>
    withApi(async (api) => {
      const res = await call(api);
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, value: res.data.data };
    }),
  );
}

/** Same, without a session (invitation acceptance, password reset). */
export async function callPublicApi<T>(
  call: (api: ApiClient) => Promise<Fetched<{ data: T }>>,
): Promise<Result<T>> {
  const res = await call(anonymousApi());
  if (!res.data) return { ok: false, error: failureFrom(res.error) };
  return { ok: true, value: res.data.data };
}
