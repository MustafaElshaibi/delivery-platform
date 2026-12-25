import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { csvRow, formatMinor } from '../../ledger/ledger.public.js';
import { StoreService } from '../../merchants/merchants.public.js';
import {
  COLUMN_HEADERS,
  IMPORT_COLUMNS,
  type ImportFile,
  readImportFile,
  stripDirectionMarks,
} from '../domain/import-file.js';
import { type CurrentCatalog, type ImportPlan, planImport } from '../domain/import-plan.js';
import { type Actor, CatalogService } from './catalog.service.js';

export interface ImportResult {
  createdProducts: number;
  updatedProducts: number;
  createdCategories: number;
}

/** Long enough for the largest accepted file on a slow machine. */
const SAVE_TIMEOUT = { maxWait: 10_000, timeout: 60_000 };

const catalogChanged = () =>
  new DomainError(
    'CONFLICT',
    'CATALOG_CHANGED',
    'The catalogue changed since this preview. Preview the file again.',
  );

/**
 * Importing a branch's catalogue from a CSV file (T-CATALOG-007, D-070).
 *
 * Preview writes nothing. Confirming sends the file again: the server reads it, plans it against
 * the catalogue as it then is, under locks, and saves only if file and catalogue still give the
 * fingerprint the preview gave. Nothing a browser says about the preview is used otherwise.
 * Products are never deleted; all writes go through CatalogService's rules, in one transaction.
 */
@Injectable()
export class CatalogImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: StoreService,
    private readonly catalog: CatalogService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditLogService,
  ) {}

  /** The branch's live products as a file to edit and upload again; only titles when empty. */
  async file(storeId: string, language: 'en' | 'ar'): Promise<{ content: string; rows: number }> {
    const { currency } = await this.stores.view(storeId);
    const current = await this.current(this.prisma, storeId);
    const amount = (minor: bigint) => formatMinor(minor, currency.exponent);
    const yesNo = (value: boolean) =>
      language === 'ar' ? (value ? 'نعم' : 'لا') : value ? 'yes' : 'no';
    const categories = new Map(current.categories.map((c) => [c.id, c]));
    const rows: string[][] = [];
    for (const p of current.products) {
      const category = categories.get(p.categoryId)!;
      const product = [category.name, category.nameAr ?? '', p.name, p.nameAr ?? ''];
      const tail = yesNo(p.requiresPrescription);
      const description = p.description ?? '';
      if (p.variants.length === 0) {
        rows.push([p.id, '', ...product, description, '', '', amount(p.priceMinor), tail]);
      }
      for (const v of p.variants) {
        rows.push([
          p.id,
          v.id,
          ...product,
          description,
          v.name,
          v.nameAr ?? '',
          amount(v.priceMinor),
          tail,
        ]);
      }
    }
    const header = IMPORT_COLUMNS.map((c) => COLUMN_HEADERS[language][c]);
    // The byte-order mark makes Excel read the Arabic as UTF-8. csvRow disarms formulas.
    return { content: '\ufeff' + [header, ...rows].map(csvRow).join(''), rows: rows.length };
  }

  async preview(storeId: string, bytes: Buffer) {
    const file = readImportFile(bytes);
    const { currency } = await this.stores.view(storeId);
    // One snapshot, so the plan and its fingerprint describe the same catalogue.
    const current = await this.prisma.$transaction((tx) => this.current(tx, storeId), {
      isolationLevel: 'RepeatableRead',
    });
    const plan = planImport(file, current, currency.exponent);
    return { plan, currency, fingerprint: fingerprint(bytes, current, currency.exponent) };
  }

  async confirm(
    storeId: string,
    bytes: Buffer,
    previewFingerprint: string,
    idempotencyKey: string,
    actor: Actor,
  ): Promise<ImportResult & { replayed: boolean }> {
    const file = readImportFile(bytes);
    const fileHash = sha256(bytes);
    const outcome = await this.idempotency.execute<ImportResult>(
      {
        scope: `user:${actor.principal.userId}`,
        operation: `POST /api/v1/merchant/stores/${storeId}/catalog/import`,
        key: idempotencyKey,
        requestHash: hashRequest({ fileHash, fingerprint: previewFingerprint }),
      },
      async (tx) => {
        await this.lock(tx, storeId, namedProducts(file));
        const { currency } = await this.stores.view(storeId, tx);
        const current = await this.current(tx, storeId);
        if (fingerprint(bytes, current, currency.exponent) !== previewFingerprint) {
          throw catalogChanged();
        }
        const plan = planImport(file, current, currency.exponent);
        if (plan.errors.length > 0) {
          throw new DomainError(
            'RULE_VIOLATION',
            'IMPORT_HAS_ERRORS',
            'The file has errors. Correct it and preview it again.',
          );
        }
        if (plan.creates.length + plan.updates.length === 0) {
          throw new DomainError(
            'RULE_VIOLATION',
            'IMPORT_NOTHING_TO_CHANGE',
            'The file changes nothing.',
          );
        }
        const body = await this.save(tx, storeId, plan, actor);
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: actor.principal.userId,
            action: 'catalog.imported',
            resourceType: 'store',
            resourceId: storeId,
            requestId: actor.ctx.requestId ?? null,
            metadata: { ...body, rows: plan.rowCount, fileSha256: fileHash },
          },
          tx,
        );
        return { status: 200, body };
      },
      SAVE_TIMEOUT,
    );
    return { ...outcome.body, replayed: outcome.replayed };
  }

  private async save(
    tx: TransactionClient,
    storeId: string,
    plan: ImportPlan,
    actor: Actor,
  ): Promise<ImportResult> {
    const created = new Map<string, string>();
    for (const category of plan.newCategories) {
      const { id } = await this.catalog.createCategoryIn(tx, storeId, category, actor);
      created.set(category.key, id);
    }
    const categoryId = (ref: { id: string } | { newKey: string }) =>
      'id' in ref ? ref.id : created.get(ref.newKey)!;

    for (const product of plan.creates) {
      await this.catalog.createProductIn(
        tx,
        storeId,
        {
          categoryId: categoryId(product.category),
          name: product.name,
          nameAr: product.nameAr,
          description: product.description,
          priceMinor: product.priceMinor.toString(),
          requiresPrescription: product.requiresPrescription,
          variants: product.variants.map((v) => ({
            name: v.name,
            nameAr: v.nameAr,
            priceMinor: v.priceMinor.toString(),
          })),
        },
        actor,
      );
    }
    for (const update of plan.updates) {
      const { category, priceMinor, ...data } = update.data;
      if (Object.keys(update.data).length > 0) {
        await this.catalog.updateProductIn(
          tx,
          storeId,
          update.productId,
          {
            ...data,
            ...(category ? { categoryId: categoryId(category) } : {}),
            ...(priceMinor !== undefined ? { priceMinor: priceMinor.toString() } : {}),
          },
          actor,
        );
      }
      for (const { variantId, ...variant } of update.variants) {
        await this.catalog.updateVariantIn(tx, update.productId, variantId, variant, actor);
      }
    }
    return {
      createdProducts: plan.creates.length,
      updatedProducts: plan.updates.length,
      createdCategories: plan.newCategories.length,
    };
  }

  /**
   * Holds what the save reads and writes until it ends: additions wait on the branch lock, edits of
   * a category or of a product the file names on their row locks. Other products stay free, so
   * buyers of them never wait. NO KEY UPDATE still lets an edit point at a category (no deadlock).
   */
  private async lock(tx: TransactionClient, storeId: string, productIds: string[]): Promise<void> {
    await this.catalog.lockBranch(tx, storeId);
    await tx.$queryRaw`SELECT id FROM categories WHERE store_id = ${storeId}::uuid
      ORDER BY id FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM products WHERE store_id = ${storeId}::uuid
      AND id = ANY(${productIds}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id
      WHERE p.store_id = ${storeId}::uuid AND p.id = ANY(${productIds}::uuid[])
      ORDER BY v.id FOR NO KEY UPDATE OF v`;
  }

  private async current(db: TransactionClient, storeId: string): Promise<CurrentCatalog> {
    const categories = await db.category.findMany({
      where: { storeId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, nameAr: true },
    });
    const products = await db.product.findMany({
      where: { storeId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        categoryId: true,
        name: true,
        nameAr: true,
        description: true,
        priceMinor: true,
        requiresPrescription: true,
        variants: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, nameAr: true, priceMinor: true },
        },
      },
    });
    const position = new Map(categories.map((c, i) => [c.id, i]));
    products.sort((a, b) => position.get(a.categoryId)! - position.get(b.categoryId)!);
    return { categories, products };
  }
}

/** The products whose rows a save of this file could write. */
const namedProducts = (file: ImportFile) => [
  ...new Set(
    file.rows.map((r) => stripDirectionMarks(r.cells.product_id).toLowerCase()).filter(isUuid),
  ),
];
const isUuid = (value: string) => /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

/** The file and everything in the catalogue that a plan can read. Sold-out switches are not in it. */
function fingerprint(bytes: Buffer, current: CurrentCatalog, exponent: number): string {
  const byId = <T extends { id: string }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
  const state = {
    exponent,
    categories: byId(current.categories),
    products: byId(current.products).map((p) => ({
      ...p,
      priceMinor: p.priceMinor.toString(),
      variants: byId(p.variants).map((v) => ({ ...v, priceMinor: v.priceMinor.toString() })),
    })),
  };
  return sha256(`${sha256(bytes)}\n${JSON.stringify(state)}`);
}
