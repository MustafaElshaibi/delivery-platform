import { createServerFn } from '@tanstack/react-start';
import { callApi, type Result } from './call';
import { bffConfig } from './config';

/** What the browser needs to open its realtime connection (T-RT-001). */
export interface RealtimeTicket {
  /** One-time, 30 s; sent as `auth.ticket`. The session itself never reaches the browser. */
  ticket: string;
  /** API origin the browser connects to, and the Socket.IO path on it. */
  url: string;
  path: string;
}

/**
 * A connection ticket for the signed-in member (TR-A20). The BFF asks the API with the session it
 * holds; the browser only ever sees the ticket. Called again on every reconnect.
 */
export const getRealtimeTicket = createServerFn({ method: 'POST' }).handler(
  async (): Promise<Result<RealtimeTicket>> => {
    const issued = await callApi((api) => api.POST('/api/v1/realtime/tickets'));
    if (!issued.ok) return issued;
    const config = bffConfig();
    return {
      ok: true,
      value: {
        ticket: issued.value.ticket,
        url: config.API_PUBLIC_URL ?? config.API_BASE_URL,
        path: issued.value.path,
      },
    };
  },
);
