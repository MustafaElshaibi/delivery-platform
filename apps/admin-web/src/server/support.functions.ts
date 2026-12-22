import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/**
 * The support desk (T-WEB-009). The API enforces `support.read` / `support.manage`, the state
 * machine, versions and auditing; the BFF only forwards the session, and the Idempotency-Key the
 * page generated for one form (a retry of that submit reuses it).
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type SupportTicket = Schemas['AdminTicketDto'];
export type SupportTicketRow = Schemas['AdminTicketRowDto'];

export const TICKET_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'WAITING_REQUESTER',
  'RESOLVED',
  'CLOSED',
] as const;
export const TICKET_CATEGORIES = [
  'ORDER',
  'DELIVERY',
  'PAYMENT',
  'ACCOUNT',
  'MERCHANT',
  'COURIER',
  'OTHER',
] as const;
export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export const REQUESTER_APPS = ['CUSTOMER_APP', 'COURIER_APP', 'MERCHANT_WEB'] as const;

interface ApiResponse<T> {
  data?: { data: T };
  error?: unknown;
  response: Response;
}

async function call<T>(
  request: (api: Parameters<Parameters<typeof withApi>[0]>[0]) => Promise<ApiResponse<T>>,
): Promise<Result<T>> {
  try {
    return await withApi(async (api) => {
      const res = await request(api);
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
}

const idempotencyKey = z.string().min(8).max(128);
const visibility = z.enum(['PUBLIC', 'INTERNAL']);
const ticketId = z.uuid();
const expectedVersion = z.number().int().min(0);

export const listTickets = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      status: z.enum(TICKET_STATUSES).optional(),
      category: z.enum(TICKET_CATEGORIES).optional(),
      priority: z.enum(TICKET_PRIORITIES).optional(),
      assignee: z.enum(['me', 'none']).optional(),
      orderId: z.uuid().optional(),
      number: z
        .string()
        .regex(/^[1-9][0-9]{0,15}$/)
        .optional(),
      sort: z.enum(['newest', 'queue']).optional(),
      cursor: z.string().max(256).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Schemas['AdminTicketPageDto']>> => {
    const query = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
    return call((api) => api.GET('/api/v1/admin/support/tickets', { params: { query } }));
  });

export const getTicket = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId }))
  .handler(async ({ data }): Promise<Result<SupportTicket>> =>
    call((api) =>
      api.GET('/api/v1/admin/support/tickets/{ticketId}', {
        params: { path: { ticketId: data.ticketId } },
      }),
    ),
  );

export const openTicket = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      idempotencyKey,
      category: z.enum(TICKET_CATEGORIES),
      priority: z.enum(TICKET_PRIORITIES),
      subject: z.string().trim().min(3).max(140),
      body: z.string().trim().min(1).max(4000),
      visibility,
      orderId: z.uuid().optional(),
      requesterId: z.uuid().optional(),
      requesterApp: z.enum(REQUESTER_APPS).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Schemas['TicketCreatedDto']>> => {
    const { idempotencyKey: key, orderId, requesterId, requesterApp, ...rest } = data;
    return call((api) =>
      api.POST('/api/v1/admin/support/tickets', {
        params: { header: { 'Idempotency-Key': key } },
        body: {
          ...rest,
          ...(orderId ? { orderId } : {}),
          ...(requesterId && requesterApp ? { requesterId, requesterApp } : {}),
        },
      }),
    );
  });

export const addTicketMessage = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId,
      idempotencyKey,
      body: z.string().trim().min(1).max(4000),
      visibility,
    }),
  )
  .handler(async ({ data }): Promise<Result<Schemas['TicketMessageCreatedDto']>> =>
    call((api) =>
      api.POST('/api/v1/admin/support/tickets/{ticketId}/messages', {
        params: {
          path: { ticketId: data.ticketId },
          header: { 'Idempotency-Key': data.idempotencyKey },
        },
        body: { body: data.body, visibility: data.visibility },
      }),
    ),
  );

export const assignTicket = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId, expectedVersion, assigneeId: z.uuid().nullable() }))
  .handler(async ({ data }): Promise<Result<SupportTicket>> =>
    call((api) =>
      api.POST('/api/v1/admin/support/tickets/{ticketId}/assign', {
        params: { path: { ticketId: data.ticketId } },
        body: { assigneeId: data.assigneeId, expectedVersion: data.expectedVersion },
      }),
    ),
  );

export const setTicketPriority = createServerFn({ method: 'POST' })
  .validator(z.object({ ticketId, expectedVersion, priority: z.enum(TICKET_PRIORITIES) }))
  .handler(async ({ data }): Promise<Result<SupportTicket>> =>
    call((api) =>
      api.POST('/api/v1/admin/support/tickets/{ticketId}/priority', {
        params: { path: { ticketId: data.ticketId } },
        body: { priority: data.priority, expectedVersion: data.expectedVersion },
      }),
    ),
  );

export const setTicketStatus = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId,
      expectedVersion,
      status: z.enum(TICKET_STATUSES),
      reason: z.string().trim().min(3).max(1000).optional(),
      resolutionNote: z.string().trim().min(3).max(1000).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<SupportTicket>> =>
    call((api) =>
      api.POST('/api/v1/admin/support/tickets/{ticketId}/status', {
        params: { path: { ticketId: data.ticketId } },
        body: {
          status: data.status,
          expectedVersion: data.expectedVersion,
          ...(data.reason ? { reason: data.reason } : {}),
          ...(data.resolutionNote ? { resolutionNote: data.resolutionNote } : {}),
        },
      }),
    ),
  );
