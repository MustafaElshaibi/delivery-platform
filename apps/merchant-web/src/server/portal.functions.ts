import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi, callPublicApi } from './call';

/**
 * Merchant portal: memberships, branch settings, hours, closures, busy mode and team (D-022).
 * The API decides membership, branch scope and capabilities on every call (ADR-0011); these
 * functions only validate the shape and forward the session.
 */

const storeRef = z.object({ storeId: z.uuid() });
const merchantRef = z.object({ merchantId: z.uuid() });
const minor = z.string().regex(/^[0-9]{1,16}$/);
const hhmm = z.string().regex(/^([01][0-9]|2[0-4]):[0-5][0-9]$/);

export const getMemberships = createServerFn({ method: 'GET' }).handler(async () =>
  callApi((api) => api.GET('/api/v1/merchant/memberships')),
);

export const getMyApplications = createServerFn({ method: 'GET' }).handler(async () =>
  callApi((api) => api.GET('/api/v1/merchant/applications')),
);

export const getStore = createServerFn({ method: 'GET' })
  .validator(storeRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}', { params: { path: { storeId: data.storeId } } }),
    ),
  );

export const updateStoreSettings = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      name: z.string().trim().min(1).max(150),
      nameAr: z.string().trim().max(150).nullable(),
      phone: z.string().trim().max(32).nullable(),
      prepTimeMinutes: z.number().int().min(1).max(240),
      minimumOrderMinor: minor.nullable(),
    }),
  )
  .handler(async ({ data: { storeId, ...body } }) =>
    callApi((api) =>
      api.PATCH('/api/v1/merchant/stores/{storeId}', {
        params: { path: { storeId } },
        body: { ...body, nameAr: body.nameAr || null, phone: body.phone || null },
      }),
    ),
  );

export const setStorePicture = createServerFn({ method: 'POST' })
  .validator(storeRef.extend({ slot: z.enum(['logo', 'cover']), fileId: z.uuid().nullable() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.PATCH('/api/v1/merchant/stores/{storeId}', {
        params: { path: { storeId: data.storeId } },
        body: data.slot === 'logo' ? { logoFileId: data.fileId } : { coverFileId: data.fileId },
      }),
    ),
  );

export const setStoreStatus = createServerFn({ method: 'POST' })
  .validator(storeRef.extend({ status: z.enum(['ACTIVE', 'PAUSED']) }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/status', {
        params: { path: { storeId: data.storeId } },
        body: { status: data.status },
      }),
    ),
  );

export const replaceHours = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      intervals: z
        .array(z.object({ dayOfWeek: z.number().int().min(0).max(6), opens: hhmm, closes: hhmm }))
        .max(28),
    }),
  )
  .handler(async ({ data }) =>
    callApi((api) =>
      api.PUT('/api/v1/merchant/stores/{storeId}/hours', {
        params: { path: { storeId: data.storeId } },
        body: { intervals: data.intervals },
      }),
    ),
  );

export const addClosure = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      startsAt: z.iso.datetime({ offset: true }),
      endsAt: z.iso.datetime({ offset: true }),
      reason: z.string().trim().min(1).max(300),
    }),
  )
  .handler(async ({ data: { storeId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/closures', {
        params: { path: { storeId } },
        body,
      }),
    ),
  );

export const removeClosure = createServerFn({ method: 'POST' })
  .validator(storeRef.extend({ closureId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.DELETE('/api/v1/merchant/stores/{storeId}/closures/{closureId}', {
        params: { path: { storeId: data.storeId, closureId: data.closureId } },
      }),
    ),
  );

export const setBusy = createServerFn({ method: 'POST' })
  .validator(storeRef.extend({ minutes: z.number().int().min(5).max(240).nullable() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.PUT('/api/v1/merchant/stores/{storeId}/busy', {
        params: { path: { storeId: data.storeId } },
        body: { minutes: data.minutes },
      }),
    ),
  );

export const getLaterSettings = createServerFn({ method: 'GET' })
  .validator(storeRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/later-orders', {
        params: { path: { storeId: data.storeId } },
      }),
    ),
  );

export const updateLaterSettings = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      enabled: z.boolean().optional(),
      minNoticeMinutes: z.number().int().min(1).max(1440).nullable().optional(),
      ordersPerWindow: z.number().int().min(1).max(500).nullable().optional(),
    }),
  )
  .handler(async ({ data: { storeId, ...body } }) =>
    callApi((api) =>
      api.PUT('/api/v1/merchant/stores/{storeId}/later-orders', {
        params: { path: { storeId } },
        body,
      }),
    ),
  );

export const listMembers = createServerFn({ method: 'GET' })
  .validator(merchantRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/members', {
        params: { path: { merchantId: data.merchantId } },
      }),
    ),
  );

/** Returns the one-time code; the page shows it once and never stores it. */
export const inviteMember = createServerFn({ method: 'POST' })
  .validator(
    merchantRef.extend({
      email: z.email(),
      role: z.enum(['OWNER', 'MANAGER', 'STAFF']),
      allBranches: z.boolean(),
      storeIds: z.array(z.uuid()).max(100),
    }),
  )
  .handler(async ({ data: { merchantId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/merchants/{merchantId}/invitations', {
        params: { path: { merchantId } },
        body:
          body.allBranches || body.role === 'OWNER'
            ? { email: body.email, role: body.role, allBranches: true }
            : { email: body.email, role: body.role, allBranches: false, storeIds: body.storeIds },
      }),
    ),
  );

export const removeMember = createServerFn({ method: 'POST' })
  .validator(merchantRef.extend({ memberId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.DELETE('/api/v1/merchant/merchants/{merchantId}/members/{memberId}', {
        params: { path: { merchantId: data.merchantId, memberId: data.memberId } },
      }),
    ),
  );

/** Public: a new member creates the account the invitation was issued for. */
export const acceptInvitation = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      token: z.string().trim().min(20).max(200),
      displayName: z.string().trim().min(1).max(80),
      password: z.string().min(1).max(200),
    }),
  )
  .handler(async ({ data }) =>
    callPublicApi((api) => api.POST('/api/v1/merchant-invitations/accept', { body: data })),
  );

/**
 * Public, existing account step 1 (T-AUTH-019): the password of the account that holds the
 * invited email; the API sends a code to that email. No session is created.
 */
export const requestInvitationCode = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      token: z.string().trim().min(20).max(200),
      password: z.string().min(1).max(200),
    }),
  )
  .handler(async ({ data }) =>
    callPublicApi((api) =>
      api.POST('/api/v1/merchant-invitations/existing-account/code', { body: data }),
    ),
  );

/** Public, existing account step 2: the code from the invited email grants the membership. */
export const acceptInvitationExisting = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      token: z.string().trim().min(20).max(200),
      challengeId: z.string().uuid(),
      code: z.string().regex(/^\d{6}$/),
    }),
  )
  .handler(async ({ data }) =>
    callPublicApi((api) =>
      api.POST('/api/v1/merchant-invitations/existing-account/accept', { body: data }),
    ),
  );

/** Signed in: an existing member joins another merchant (the verified email must match). */
export const acceptInvitationSignedIn = createServerFn({ method: 'POST' })
  .validator(z.object({ token: z.string().trim().min(20).max(200) }))
  .handler(async ({ data }) =>
    callApi((api) => api.POST('/api/v1/me/merchant-invitations/accept', { body: data })),
  );
