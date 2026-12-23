import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/**
 * Branch catalog and stock (T-CATALOG-001/002, T-INVENTORY-001, D-010). Prices travel as minor-unit
 * digit strings; the page converts for display only. The API enforces capabilities
 * (catalog.manage, inventory.availability, inventory.manage) and every catalog rule.
 */

const storeRef = z.object({ storeId: z.uuid() });
const minor = z.string().regex(/^[0-9]{1,16}$/);
const name = z.string().trim().min(1).max(150);
const optionalAr = z.string().trim().max(150).optional();
const withAr = <T extends object>(value: T & { nameAr?: string }) => {
  const { nameAr, ...rest } = value;
  return nameAr ? { ...rest, nameAr } : rest;
};

export const getCatalog = createServerFn({ method: 'GET' })
  .validator(storeRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/catalog', {
        params: { path: { storeId: data.storeId } },
      }),
    ),
  );

export const createCategory = createServerFn({ method: 'POST' })
  .validator(storeRef.extend({ name: z.string().trim().min(1).max(100), nameAr: optionalAr }))
  .handler(async ({ data: { storeId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/categories', {
        params: { path: { storeId } },
        body: withAr(body),
      }),
    ),
  );

export const updateCategory = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      categoryId: z.uuid(),
      name: z.string().trim().min(1).max(100).optional(),
      isActive: z.boolean().optional(),
    }),
  )
  .handler(async ({ data: { storeId, categoryId, ...body } }) =>
    callApi((api) =>
      api.PATCH('/api/v1/merchant/stores/{storeId}/categories/{categoryId}', {
        params: { path: { storeId, categoryId } },
        body,
      }),
    ),
  );

const optionGroup = z.object({
  name: z.string().trim().min(1).max(100),
  minSelect: z.number().int().min(0).max(50),
  maxSelect: z.number().int().min(1).max(50),
  options: z
    .array(z.object({ name: z.string().trim().min(1).max(100), priceMinor: minor }))
    .min(1)
    .max(50),
});

export const createProduct = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      categoryId: z.uuid(),
      name,
      nameAr: optionalAr,
      description: z.string().trim().max(1000).optional(),
      priceMinor: minor,
      variants: z
        .array(z.object({ name: z.string().trim().min(1).max(100), priceMinor: minor }))
        .max(30),
      optionGroups: z.array(optionGroup).max(20),
      requiresPrescription: z.boolean().optional(),
    }),
  )
  .handler(async ({ data: { storeId, description, variants, optionGroups, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/products', {
        params: { path: { storeId } },
        body: {
          ...withAr(body),
          ...(description ? { description } : {}),
          ...(variants.length > 0 ? { variants } : {}),
          ...(optionGroups.length > 0 ? { optionGroups } : {}),
        },
      }),
    ),
  );

export const updateProduct = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      productId: z.uuid(),
      name: name.optional(),
      priceMinor: minor.optional(),
      categoryId: z.uuid().optional(),
      isActive: z.boolean().optional(),
      // A finished picture this member uploaded; null removes it (T-CATALOG-003).
      imageFileId: z.uuid().nullable().optional(),
      // Only `true`: the mark is removed by platform support (D-069).
      requiresPrescription: z.literal(true).optional(),
    }),
  )
  .handler(async ({ data: { storeId, productId, ...body } }) =>
    callApi((api) =>
      api.PATCH('/api/v1/merchant/stores/{storeId}/products/{productId}', {
        params: { path: { storeId, productId } },
        body,
      }),
    ),
  );

export const deleteProduct = createServerFn({ method: 'POST' })
  .validator(storeRef.extend({ productId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.DELETE('/api/v1/merchant/stores/{storeId}/products/{productId}', {
        params: { path: { storeId: data.storeId, productId: data.productId } },
      }),
    ),
  );

/** Sold out / available again for a product, one variant, or one option. */
export const setAvailability = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      productId: z.uuid(),
      available: z.boolean(),
      variantId: z.uuid().optional(),
      optionId: z.uuid().optional(),
    }),
  )
  .handler(async ({ data: { storeId, productId, ...body } }) =>
    callApi((api) =>
      api.PUT('/api/v1/merchant/stores/{storeId}/products/{productId}/availability', {
        params: { path: { storeId, productId } },
        body,
      }),
    ),
  );

export const getStock = createServerFn({ method: 'GET' })
  .validator(storeRef)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/inventory', {
        params: { path: { storeId: data.storeId } },
      }),
    ),
  );

export const adjustStock = createServerFn({ method: 'POST' })
  .validator(
    storeRef.extend({
      itemId: z.uuid(),
      onHand: z.number().int().min(0).max(1_000_000),
      reason: z.string().trim().min(3).max(300),
    }),
  )
  .handler(async ({ data: { storeId, itemId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/inventory/{itemId}/adjust', {
        params: { path: { storeId, itemId } },
        body,
      }),
    ),
  );
