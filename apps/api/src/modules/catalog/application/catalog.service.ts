import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { CAPPED_PAGE_SIZE, type Paged, pageOfRows } from '../../../platform/http/paging.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { FileQueries } from '../../files/files.public.js';
import { InventoryService } from '../../inventory/inventory.public.js';
import { StoreService } from '../../merchants/merchants.public.js';

export interface Actor {
  principal: Principal;
  ctx: RequestContext;
}

export interface OptionInput {
  name: string;
  nameAr?: string | null;
  priceMinor?: string;
}
export interface OptionGroupInput {
  name: string;
  nameAr?: string | null;
  minSelect: number;
  maxSelect: number;
  options: OptionInput[];
}
export interface VariantInput {
  name: string;
  nameAr?: string | null;
  priceMinor: string;
}
export interface CreateProductInput {
  categoryId: string;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  priceMinor: string;
  sortOrder?: number;
  requiresPrescription?: boolean;
  variants?: VariantInput[];
  optionGroups?: OptionGroupInput[];
}
export interface UpdateProductInput {
  categoryId?: string;
  name?: string;
  nameAr?: string | null;
  description?: string | null;
  priceMinor?: string;
  isActive?: boolean;
  sortOrder?: number;
  /** A READY PRODUCT_IMAGE file the same member uploaded; null removes the picture. */
  imageFileId?: string | null;
  /** True marks the product (D-069). This path never clears the mark. */
  requiresPrescription?: boolean;
}

export interface ProductView {
  id: string;
  categoryId: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  priceMinor: string;
  isActive: boolean;
  isAvailable: boolean;
  sortOrder: number;
  /** Public URL of the picture, or null (none, or its file was deleted). */
  imageUrl: string | null;
  imageFileId: string | null;
  requiresPrescription: boolean;
  variants: {
    id: string;
    name: string;
    nameAr: string | null;
    priceMinor: string;
    isAvailable: boolean;
    isActive: boolean;
  }[];
  optionGroups: {
    id: string;
    name: string;
    nameAr: string | null;
    minSelect: number;
    maxSelect: number;
    options: {
      id: string;
      name: string;
      nameAr: string | null;
      priceMinor: string;
      isAvailable: boolean;
    }[];
  }[];
}

export interface AdminProductView {
  id: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  categoryName: string;
  categoryNameAr: string | null;
  isActive: boolean;
  requiresPrescription: boolean;
  imageFileId: string | null;
  imageUrl: string | null;
}

export interface CategoryView {
  id: string;
  name: string;
  nameAr: string | null;
  sortOrder: number;
  isActive: boolean;
  products: ProductView[];
}

const MAX_MINOR = 1_000_000_000_000_000n;
const invalid = (code: string, message: string, field: string, issue: string) =>
  new DomainError('INVALID_INPUT', code, message, [{ field, issue }]);

function money(value: string, field: string): bigint {
  if (!/^[0-9]{1,16}$/.test(value) || BigInt(value) > MAX_MINOR) {
    throw invalid(
      'INVALID_PRICE',
      'Price is not valid.',
      field,
      'minor units as a decimal string, 0–10^15',
    );
  }
  return BigInt(value);
}

function text(value: string, field: string, max: number): string {
  const v = value.trim();
  if (v.length < 1 || v.length > max)
    throw invalid('VALIDATION_FAILED', `${field} is not valid.`, field, `1–${max} characters`);
  return v;
}
const optionalText = (value: string | null | undefined, field: string, max: number) =>
  value ? text(value, field, max) : null;

function uniqueNames(names: string[], field: string): void {
  const lower = names.map((n) => n.trim().toLowerCase());
  if (new Set(lower).size !== lower.length)
    throw invalid('VALIDATION_FAILED', 'Names must be unique.', field, 'duplicate name');
}

const productNotFound = () =>
  new DomainError('NOT_FOUND', 'PRODUCT_NOT_FOUND', 'Product not found.');
const categoryNotFound = () =>
  new DomainError('NOT_FOUND', 'CATEGORY_NOT_FOUND', 'Category not found.');

/**
 * Branch catalog (T-CATALOG-001/002). Prices are minor units of the branch's market currency
 * (D-003a), exchanged as decimal strings. Products are soft-deleted (orders keep snapshots).
 * In TRACKED branches every sellable unit gets an inventory item (D-010); AVAILABILITY_ONLY
 * branches use availability flags and never invent quantities.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditLogService,
    private readonly files: FileQueries,
  ) {}

  async view(storeId: string): Promise<CategoryView[]> {
    const categories = await this.prisma.category.findMany({
      where: { storeId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        products: {
          where: { deletedAt: null },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: {
            variants: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] },
            optionGroups: {
              orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
              include: { options: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] } },
            },
          },
        },
      },
    });
    const images = await this.files.publicFiles(
      'PRODUCT_IMAGE',
      categories.flatMap((c) => c.products.flatMap((p) => (p.imageFileId ? [p.imageFileId] : []))),
    );
    return categories.map((c) => ({
      id: c.id,
      name: c.name,
      nameAr: c.nameAr,
      sortOrder: c.sortOrder,
      isActive: c.isActive,
      products: c.products.map((p) => ({
        id: p.id,
        categoryId: p.categoryId,
        name: p.name,
        nameAr: p.nameAr,
        description: p.description,
        priceMinor: p.priceMinor.toString(),
        isActive: p.isActive,
        isAvailable: p.isAvailable,
        sortOrder: p.sortOrder,
        imageUrl: p.imageFileId ? (images.get(p.imageFileId)?.url ?? null) : null,
        imageFileId: p.imageFileId,
        requiresPrescription: p.requiresPrescription,
        variants: p.variants.map((v) => ({
          id: v.id,
          name: v.name,
          nameAr: v.nameAr,
          priceMinor: v.priceMinor.toString(),
          isAvailable: v.isAvailable,
          isActive: v.isActive,
        })),
        optionGroups: p.optionGroups.map((g) => ({
          id: g.id,
          name: g.name,
          nameAr: g.nameAr,
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          options: g.options.map((o) => ({
            id: o.id,
            name: o.name,
            nameAr: o.nameAr,
            priceMinor: o.priceMinor.toString(),
            isAvailable: o.isAvailable,
          })),
        })),
      })),
    }));
  }

  async createCategory(
    storeId: string,
    input: { name: string; nameAr?: string | null; sortOrder?: number },
    actor: Actor,
  ) {
    try {
      return await this.prisma.$transaction((tx) =>
        this.createCategoryIn(tx, storeId, input, actor),
      );
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw new DomainError(
          'CONFLICT',
          'CATEGORY_NAME_TAKEN',
          'A category with this name already exists.',
        );
      }
      throw error;
    }
  }

  /** The same inside a caller's transaction (catalogue import). */
  async createCategoryIn(
    tx: TransactionClient,
    storeId: string,
    input: { name: string; nameAr?: string | null; sortOrder?: number },
    actor: Actor,
  ): Promise<CategoryView> {
    const name = text(input.name, 'name', 100);
    const nameAr = optionalText(input.nameAr, 'nameAr', 100);
    await this.lockBranch(tx, storeId);
    const c = await tx.category.create({
      data: { storeId, name, nameAr, sortOrder: input.sortOrder ?? 0 },
    });
    await this.record(tx, actor, 'catalog.category_created', 'category', c.id, { storeId });
    return {
      id: c.id,
      name: c.name,
      nameAr: c.nameAr,
      sortOrder: c.sortOrder,
      isActive: c.isActive,
      products: [],
    };
  }

  async updateCategory(
    storeId: string,
    categoryId: string,
    input: { name?: string; nameAr?: string | null; sortOrder?: number; isActive?: boolean },
    actor: Actor,
  ): Promise<void> {
    const data: { name?: string; nameAr?: string | null; sortOrder?: number; isActive?: boolean } =
      {};
    if (input.name !== undefined) data.name = text(input.name, 'name', 100);
    if (input.nameAr !== undefined) data.nameAr = optionalText(input.nameAr, 'nameAr', 100);
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;
    if (input.isActive !== undefined) data.isActive = input.isActive;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.category
        .updateMany({ where: { id: categoryId, storeId }, data })
        .catch((error: unknown) => {
          if ((error as { code?: string }).code === 'P2002') {
            throw new DomainError(
              'CONFLICT',
              'CATEGORY_NAME_TAKEN',
              'A category with this name already exists.',
            );
          }
          throw error;
        });
      if (updated.count === 0) throw categoryNotFound();
      await this.record(tx, actor, 'catalog.category_updated', 'category', categoryId, {
        changed: Object.keys(data),
      });
    });
  }

  async createProduct(
    storeId: string,
    input: CreateProductInput,
    actor: Actor,
  ): Promise<ProductView> {
    const productId = await this.prisma.$transaction((tx) =>
      this.createProductIn(tx, storeId, input, actor),
    );
    return this.product(storeId, productId);
  }

  /** The same inside a caller's transaction (catalogue import); returns the new id. */
  async createProductIn(
    tx: TransactionClient,
    storeId: string,
    input: CreateProductInput,
    actor: Actor,
  ): Promise<string> {
    const name = text(input.name, 'name', 150);
    const nameAr = optionalText(input.nameAr, 'nameAr', 150);
    const description = input.description ? input.description.trim().slice(0, 1000) : null;
    const priceMinor = money(input.priceMinor, 'priceMinor');
    const variants = (input.variants ?? []).map((v, i) => ({
      name: text(v.name, `variants[${i}].name`, 100),
      nameAr: optionalText(v.nameAr, `variants[${i}].nameAr`, 100),
      priceMinor: money(v.priceMinor, `variants[${i}].priceMinor`),
      sortOrder: i,
    }));
    uniqueNames(
      variants.map((v) => v.name),
      'variants',
    );
    const groups = (input.optionGroups ?? []).map((g, i) => {
      if (
        !Number.isInteger(g.minSelect) ||
        !Number.isInteger(g.maxSelect) ||
        g.minSelect < 0 ||
        g.maxSelect < 1 ||
        g.minSelect > g.maxSelect ||
        g.maxSelect > 50
      ) {
        throw invalid(
          'INVALID_OPTION_RULES',
          'Option selection rules are not valid.',
          `optionGroups[${i}]`,
          '0 ≤ minSelect ≤ maxSelect, 1 ≤ maxSelect ≤ 50',
        );
      }
      if (g.options.length < 1 || g.minSelect > g.options.length) {
        throw invalid(
          'INVALID_OPTION_RULES',
          'Option selection rules are not valid.',
          `optionGroups[${i}].options`,
          'needs at least minSelect options (and at least one)',
        );
      }
      const options = g.options.map((o, k) => ({
        name: text(o.name, `optionGroups[${i}].options[${k}].name`, 100),
        nameAr: optionalText(o.nameAr, `optionGroups[${i}].options[${k}].nameAr`, 100),
        priceMinor: money(o.priceMinor ?? '0', `optionGroups[${i}].options[${k}].priceMinor`),
        sortOrder: k,
      }));
      uniqueNames(
        options.map((o) => o.name),
        `optionGroups[${i}].options`,
      );
      return {
        name: text(g.name, `optionGroups[${i}].name`, 100),
        nameAr: optionalText(g.nameAr, `optionGroups[${i}].nameAr`, 100),
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        sortOrder: i,
        options,
      };
    });
    uniqueNames(
      groups.map((g) => g.name),
      'optionGroups',
    );

    // Same lock as the inventory-mode switch; the mode is read inside this transaction.
    await this.lockBranch(tx, storeId);
    const store = await this.stores.view(storeId, tx);
    const category = await tx.category.findFirst({
      where: { id: input.categoryId, storeId },
      select: { id: true },
    });
    if (!category) throw categoryNotFound();
    const product = await tx.product.create({
      data: {
        storeId,
        categoryId: category.id,
        name,
        nameAr,
        description,
        priceMinor,
        sortOrder: input.sortOrder ?? 0,
        requiresPrescription: input.requiresPrescription ?? false,
        variants: { create: variants },
        optionGroups: {
          create: groups.map(({ options, ...g }) => ({ ...g, options: { create: options } })),
        },
      },
      include: { variants: { select: { id: true } } },
    });
    if (store.inventoryMode === 'TRACKED') {
      const units = product.variants.length > 0 ? product.variants.map((v) => v.id) : [null];
      for (const variantId of units)
        await this.inventory.ensureItem(tx, { storeId, productId: product.id, variantId });
    }
    await this.record(tx, actor, 'catalog.product_created', 'product', product.id, {
      storeId,
      priceMinor: priceMinor.toString(),
      variants: variants.length,
      ...(product.requiresPrescription ? { requiresPrescription: true } : {}),
    });
    return product.id;
  }

  async updateProduct(
    storeId: string,
    productId: string,
    input: UpdateProductInput,
    actor: Actor,
  ): Promise<ProductView> {
    await this.prisma.$transaction((tx) =>
      this.updateProductIn(tx, storeId, productId, input, actor),
    );
    return this.product(storeId, productId);
  }

  /** The same inside a caller's transaction (catalogue import). */
  async updateProductIn(
    tx: TransactionClient,
    storeId: string,
    productId: string,
    input: UpdateProductInput,
    actor: Actor,
  ): Promise<void> {
    const data: {
      categoryId?: string;
      name?: string;
      nameAr?: string | null;
      description?: string | null;
      priceMinor?: bigint;
      isActive?: boolean;
      sortOrder?: number;
      imageFileId?: string | null;
      requiresPrescription?: boolean;
    } = {};
    if (input.name !== undefined) data.name = text(input.name, 'name', 150);
    if (input.nameAr !== undefined) data.nameAr = optionalText(input.nameAr, 'nameAr', 150);
    if (input.description !== undefined)
      data.description = input.description ? input.description.trim().slice(0, 1000) : null;
    if (input.priceMinor !== undefined) data.priceMinor = money(input.priceMinor, 'priceMinor');
    if (input.isActive !== undefined) data.isActive = input.isActive;
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;
    // Only `true` is ever written here: a concurrent mark can never be undone by a stale form.
    if (input.requiresPrescription) data.requiresPrescription = true;
    if (input.imageFileId !== undefined) {
      if (
        input.imageFileId !== null &&
        !(await this.files.isAttachable('PRODUCT_IMAGE', input.imageFileId, actor.principal.userId))
      ) {
        throw invalid(
          'IMAGE_NOT_USABLE',
          'This picture cannot be used.',
          'imageFileId',
          'a finished product image you uploaded',
        );
      }
      data.imageFileId = input.imageFileId;
    }
    if (input.categoryId !== undefined) {
      const category = await tx.category.findFirst({
        where: { id: input.categoryId, storeId },
        select: { id: true },
      });
      if (!category) throw categoryNotFound();
      data.categoryId = category.id;
    }
    if (input.requiresPrescription === false) {
      const marked = await tx.product.findFirst({
        where: { id: productId, storeId, deletedAt: null, requiresPrescription: true },
        select: { id: true },
      });
      if (marked) {
        throw new DomainError(
          'FORBIDDEN',
          'PRESCRIPTION_CLEAR_STAFF_ONLY',
          'Only platform support can remove the prescription mark.',
          [{ field: 'requiresPrescription', issue: 'ask support' }],
        );
      }
    }
    const updated = await tx.product.updateMany({
      where: { id: productId, storeId, deletedAt: null },
      data: { ...data, version: { increment: 1 } },
    });
    if (updated.count === 0) throw productNotFound();
    await this.record(tx, actor, 'catalog.product_updated', 'product', productId, {
      changed: Object.keys(data),
      ...(data.priceMinor !== undefined ? { priceMinor: data.priceMinor.toString() } : {}),
    });
  }

  /**
   * A size's name, Arabic name or price. Only the catalogue import changes these; the caller holds
   * the branch lock and has checked that the size is one of this branch's product.
   */
  async updateVariantIn(
    tx: TransactionClient,
    productId: string,
    variantId: string,
    input: { name?: string; nameAr?: string; priceMinor?: bigint },
    actor: Actor,
  ): Promise<void> {
    const data: { name?: string; nameAr?: string | null; priceMinor?: bigint } = {};
    if (input.name !== undefined) data.name = text(input.name, 'name', 100);
    if (input.nameAr !== undefined) data.nameAr = optionalText(input.nameAr, 'nameAr', 100);
    if (input.priceMinor !== undefined)
      data.priceMinor = money(input.priceMinor.toString(), 'priceMinor');
    const updated = await tx.productVariant.updateMany({
      where: { id: variantId, productId },
      data,
    });
    if (updated.count === 0) throw productNotFound();
    await tx.product.update({ where: { id: productId }, data: { version: { increment: 1 } } });
    await this.record(tx, actor, 'catalog.product_updated', 'product', productId, {
      variantId,
      changed: Object.keys(data),
      ...(data.priceMinor !== undefined ? { priceMinor: data.priceMinor.toString() } : {}),
    });
  }

  /** Serialises everything that adds to a branch's catalogue, and the inventory-mode switch. */
  lockBranch(tx: TransactionClient, storeId: string): Promise<void> {
    return this.inventory.lockStore(tx, storeId);
  }

  /** Soft delete: past orders keep their snapshot; the product disappears from the catalog. */
  async deleteProduct(storeId: string, productId: string, actor: Actor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.product.updateMany({
        where: { id: productId, storeId, deletedAt: null },
        data: { deletedAt: new Date(), isActive: false, version: { increment: 1 } },
      });
      if (updated.count === 0) throw productNotFound();
      await this.record(tx, actor, 'catalog.product_deleted', 'product', productId, { storeId });
    });
  }

  /**
   * Admin: every product of a branch that is not deleted, newest first, whatever the branch or the
   * product is doing: staff review a list before it opens (D-069).
   */
  async adminProducts(
    storeId: string,
    filter: { q?: string; requiresPrescription?: boolean; cursor?: string; limit?: number },
  ): Promise<Paged<AdminProductView>> {
    await this.stores.view(storeId);
    const limit = filter.limit ?? CAPPED_PAGE_SIZE;
    const q = filter.q?.trim();
    // Keyset on the id (UUIDv7): a mark changed between two pages moves no row.
    const rows = await this.prisma.product.findMany({
      where: {
        storeId,
        deletedAt: null,
        ...(filter.cursor ? { id: { lt: filter.cursor } } : {}),
        ...(filter.requiresPrescription === undefined
          ? {}
          : { requiresPrescription: filter.requiresPrescription }),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { nameAr: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { category: { select: { name: true, nameAr: true } } },
    });
    const images = await this.files.publicFiles(
      'PRODUCT_IMAGE',
      rows.flatMap((p) => (p.imageFileId ? [p.imageFileId] : [])),
    );
    return pageOfRows(rows, limit, (p) => ({
      id: p.id,
      name: p.name,
      nameAr: p.nameAr,
      description: p.description,
      categoryName: p.category.name,
      categoryNameAr: p.category.nameAr,
      isActive: p.isActive,
      requiresPrescription: p.requiresPrescription,
      imageFileId: p.imageFileId,
      imageUrl: p.imageFileId ? (images.get(p.imageFileId)?.url ?? null) : null,
    }));
  }

  /**
   * Admin: staff set a missing mark or remove one (the only way it is removed), with a reason on
   * the audit trail (D-069).
   */
  async setPrescriptionMark(
    storeId: string,
    productId: string,
    required: boolean,
    reason: string,
    actor: Actor,
  ): Promise<void> {
    const why = reason.trim();
    if (why.length < 3 || why.length > 500) {
      throw invalid('VALIDATION_FAILED', 'A reason is required.', 'reason', '3–500 characters');
    }
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.product.updateMany({
        where: { id: productId, storeId, deletedAt: null, requiresPrescription: !required },
        data: { requiresPrescription: required, version: { increment: 1 } },
      });
      if (updated.count === 0) {
        const exists = await tx.product.findFirst({
          where: { id: productId, storeId, deletedAt: null },
          select: { id: true },
        });
        if (!exists) throw productNotFound();
        throw required
          ? new DomainError(
              'CONFLICT',
              'PRESCRIPTION_ALREADY_MARKED',
              'This product is already marked as needing a prescription.',
            )
          : new DomainError(
              'CONFLICT',
              'PRESCRIPTION_NOT_MARKED',
              'This product is not marked as needing a prescription.',
            );
      }
      const action = required ? 'catalog.prescription_marked' : 'catalog.prescription_cleared';
      await this.record(tx, actor, action, 'product', productId, { storeId, reason: why });
    });
  }

  /**
   * Admin: switch a branch between AVAILABILITY_ONLY and TRACKED (D-010) consistently.
   * To TRACKED: every existing sellable unit gets a stock row (starting at 0) in the same
   * transaction. Away from TRACKED: refused while reservations are active.
   */
  async changeInventoryMode(storeId: string, mode: 'AVAILABILITY_ONLY' | 'TRACKED', actor: Actor) {
    return this.prisma.$transaction(async (tx) => {
      await this.inventory.lockStore(tx, storeId);
      const store = await this.stores.view(storeId, tx);
      if (store.inventoryMode === mode) return store;
      if (mode === 'TRACKED') {
        const products = await tx.product.findMany({
          where: { storeId, deletedAt: null },
          select: { id: true, variants: { select: { id: true } } },
        });
        for (const p of products) {
          const units = p.variants.length > 0 ? p.variants.map((v) => v.id) : [null];
          for (const variantId of units)
            await this.inventory.ensureItem(tx, { storeId, productId: p.id, variantId });
        }
      } else if (await this.inventory.hasActiveReservations(tx, storeId)) {
        throw new DomainError(
          'CONFLICT',
          'INVENTORY_MODE_LOCKED',
          'The branch has stock reserved for open orders; finish or cancel them first.',
        );
      }
      await this.stores.setInventoryMode(tx, storeId, mode, actor);
      return this.stores.view(storeId, tx);
    });
  }

  /** Sold-out switch for a product, one variant or one option. */
  async setAvailability(
    storeId: string,
    productId: string,
    input: { available: boolean; variantId?: string; optionId?: string },
    actor: Actor,
  ): Promise<ProductView> {
    await this.prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: productId, storeId, deletedAt: null },
        select: { id: true },
      });
      if (!product) throw productNotFound();
      let count: number;
      if (input.variantId) {
        count = (
          await tx.productVariant.updateMany({
            where: { id: input.variantId, productId },
            data: { isAvailable: input.available },
          })
        ).count;
      } else if (input.optionId) {
        count = (
          await tx.productOption.updateMany({
            where: { id: input.optionId, group: { productId } },
            data: { isAvailable: input.available },
          })
        ).count;
      } else {
        count = (
          await tx.product.updateMany({
            where: { id: productId },
            data: { isAvailable: input.available, version: { increment: 1 } },
          })
        ).count;
      }
      if (count === 0) throw productNotFound();
      await this.record(tx, actor, 'catalog.availability_changed', 'product', productId, {
        ...input,
      });
    });
    return this.product(storeId, productId);
  }

  private async product(storeId: string, productId: string): Promise<ProductView> {
    const all = await this.view(storeId);
    const found = all.flatMap((c) => c.products).find((p) => p.id === productId);
    if (!found) throw productNotFound();
    return found;
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType,
        resourceId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}
