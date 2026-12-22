import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { TICKET_CATEGORIES, validBody, validSubject } from '../lib/support';
import { callApi } from './call';

/**
 * The signed-in member's own support tickets (T-SUPPORT-002, ADR-0040). The API lists only the
 * tickets this account opened from the merchant portal, checks an order against the member's
 * branches, and never returns internal notes, assignee or priority.
 */
const ticketRef = z.object({ ticketId: z.uuid() });
const idempotencyKey = z.uuid();
const body = z.string().refine(validBody);

export const listTickets = createServerFn({ method: 'GET' })
  .validator(z.object({ cursor: z.uuid().optional() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/support/tickets', {
        params: { query: { limit: 20, ...(data.cursor ? { cursor: data.cursor } : {}) } },
      }),
    ),
  );

export const getTicket = createServerFn({ method: 'GET' })
  .validator(ticketRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/support/tickets/{ticketId}', {
        params: { path: { ticketId: data.ticketId } },
      }),
    ),
  );

export const openTicket = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      idempotencyKey,
      category: z.enum(TICKET_CATEGORIES),
      subject: z.string().refine(validSubject),
      body,
      orderId: z.uuid().optional(),
    }),
  )
  .handler(async ({ data: { idempotencyKey: key, orderId, ...rest } }) =>
    callApi((api) =>
      api.POST('/api/v1/support/tickets', {
        params: { header: { 'Idempotency-Key': key } },
        body: { ...rest, ...(orderId ? { orderId } : {}) },
      }),
    ),
  );

export const replyToTicket = createServerFn({ method: 'POST' })
  .validator(ticketRef.extend({ idempotencyKey, body }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/support/tickets/{ticketId}/messages', {
        params: {
          path: { ticketId: data.ticketId },
          header: { 'Idempotency-Key': data.idempotencyKey },
        },
        body: { body: data.body },
      }),
    ),
  );
