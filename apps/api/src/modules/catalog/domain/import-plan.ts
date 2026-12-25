import {
  type ImportColumn,
  type ImportFile,
  type ImportRow,
  parseAmount,
  stripDirectionMarks,
} from './import-file.js';

/**
 * What a catalogue file would do to a branch (T-CATALOG-007), worked out without writing.
 * Rows meet existing products by the ids of the downloaded file, never by name: a row without an
 * id is a new product, and is refused when its category already has a product of that name.
 * A blank cell changes nothing, and a product the file does not mention is left alone.
 */

export interface CurrentVariant {
  id: string;
  name: string;
  nameAr: string | null;
  priceMinor: bigint;
}
export interface CurrentProduct {
  id: string;
  categoryId: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  priceMinor: bigint;
  requiresPrescription: boolean;
  variants: CurrentVariant[];
}
export interface CurrentCatalog {
  categories: { id: string; name: string; nameAr: string | null }[];
  products: CurrentProduct[];
}

export interface RowError {
  row: number;
  /** The column's title as the file writes it. */
  column: string;
  code: string;
  message: string;
}

export type CategoryRef = { id: string; name: string } | { newKey: string; name: string };

export interface NewCategory {
  key: string;
  name: string;
  nameAr: string | null;
}
export interface NewProduct {
  row: number;
  category: CategoryRef;
  name: string;
  nameAr: string | null;
  description: string | null;
  priceMinor: bigint;
  requiresPrescription: boolean;
  variants: { row: number; name: string; nameAr: string | null; priceMinor: bigint }[];
}
export type ChangedField =
  | 'category'
  | 'name'
  | 'nameAr'
  | 'description'
  | 'price'
  | 'requiresPrescription'
  | 'variant'
  | 'variantAr'
  | 'variantPrice';
export interface Change {
  row: number;
  field: ChangedField;
  /** Amounts are minor units; yes/no fields are "true" or "false". */
  from: string | null;
  to: string;
  /** The size a change belongs to, by its current name; null for the product itself. */
  size: string | null;
}
export interface ProductUpdate {
  productId: string;
  name: string;
  changes: Change[];
  data: {
    category?: CategoryRef;
    name?: string;
    nameAr?: string;
    description?: string;
    priceMinor?: bigint;
    requiresPrescription?: true;
  };
  variants: { variantId: string; name?: string; nameAr?: string; priceMinor?: bigint }[];
}
export interface ImportPlan {
  rowCount: number;
  newCategories: NewCategory[];
  creates: NewProduct[];
  updates: ProductUpdate[];
  unchanged: number;
  errors: RowError[];
}

const MAX_VARIANTS = 30;
const LIMITS: Partial<Record<ImportColumn, number>> = {
  category: 100,
  category_ar: 100,
  name: 150,
  name_ar: 150,
  description: 1000,
  variant: 100,
  variant_ar: 100,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const YES = new Set(['yes', 'true', '1', 'نعم']);
const NO = new Set(['no', 'false', '0', 'لا']);

export const nameKey = (value: string) => value.normalize('NFC').trim().toLowerCase();

const AMOUNT_MESSAGES = {
  INVALID_AMOUNT: 'This is not an amount. Write digits only, with a dot before the decimals.',
  AMBIGUOUS_AMOUNT:
    'The comma can mean thousands or decimals. Write the number without it, or add the decimals.',
  TOO_PRECISE: 'More decimals than the currency has. Amounts are never rounded.',
  AMOUNT_TOO_LARGE: 'The amount is too large.',
};

/** Tabs and line breaks belong in a description only. */
const hasControlCharacter = (value: string, multiline: boolean) =>
  [...value].some((c) => c < ' ' && !(multiline && '\t\n\r'.includes(c)));

interface Parsed {
  row: ImportRow;
  price: bigint | null;
  prescription: boolean | null;
}

export function planImport(
  file: ImportFile,
  current: CurrentCatalog,
  exponent: number,
): ImportPlan {
  const errors: RowError[] = [];
  const fail = (row: ImportRow, column: ImportColumn, code: string, message: string) => {
    errors.push({ row: row.row, column: file.headers[column], code, message });
  };

  // ── Each cell on its own ──
  const parsed: Parsed[] = file.rows.map((row) => {
    const { cells } = row;
    for (const [column, max] of Object.entries(LIMITS) as [ImportColumn, number][]) {
      const value = cells[column];
      if (value.length > max) fail(row, column, 'TOO_LONG', `Use at most ${max} characters.`);
      else if (hasControlCharacter(value, column === 'description'))
        fail(
          row,
          column,
          'INVALID_CHARACTERS',
          'The cell holds a line break or a control character.',
        );
    }
    let price: bigint | null = null;
    if (cells.price !== '') {
      const amount = parseAmount(cells.price, exponent);
      if (typeof amount === 'bigint') price = amount;
      else fail(row, 'price', amount, AMOUNT_MESSAGES[amount]);
    }
    let prescription: boolean | null = null;
    const flag = stripDirectionMarks(cells.requires_prescription).toLowerCase();
    if (flag !== '') {
      if (YES.has(flag)) prescription = true;
      else if (NO.has(flag)) prescription = false;
      else fail(row, 'requires_prescription', 'INVALID_YES_NO', 'Write yes or no.');
    }
    return { row, price, prescription };
  });

  const categoriesById = new Map(current.categories.map((c) => [c.id, c]));
  const productsById = new Map(current.products.map((p) => [p.id, p]));
  const newCategories = new Map<string, NewCategory & { arRow: ImportRow | null }>();

  /** The category a row names: an existing one, or one the import will create. */
  const categoryOf = (row: ImportRow): CategoryRef | null => {
    const { category: name, category_ar: nameAr } = row.cells;
    const key = nameKey(name);
    const matches = current.categories.filter((c) => nameKey(c.name) === key);
    const found =
      matches.find((c) => c.name === name) ?? (matches.length === 1 ? matches[0] : null);
    if (found) {
      if (nameAr !== '' && nameAr !== found.nameAr) {
        fail(
          row,
          'category_ar',
          'CATEGORY_CANNOT_BE_RENAMED',
          'A file does not rename a category. Leave it as it is or empty.',
        );
      }
      return { id: found.id, name: found.name };
    }
    if (matches.length > 1) {
      fail(row, 'category', 'AMBIGUOUS_CATEGORY', 'Several categories have this name.');
      return null;
    }
    const known = newCategories.get(key);
    if (!known) {
      newCategories.set(key, { key, name, nameAr: nameAr || null, arRow: nameAr ? row : null });
    } else if (nameAr !== '') {
      if (known.nameAr === null) known.nameAr = nameAr;
      else if (known.nameAr !== nameAr) {
        fail(
          row,
          'category_ar',
          'CONFLICTING_ROWS',
          'Another row writes this category differently.',
        );
      }
    }
    return { newKey: key, name: newCategories.get(key)!.name };
  };

  // ── Rows of one product together ──
  const existing = new Map<string, Parsed[]>();
  const fresh = new Map<string, Parsed[]>();
  for (const item of parsed) {
    const { row } = item;
    const id = stripDirectionMarks(row.cells.product_id).toLowerCase();
    if (id !== '') {
      if (!UUID.test(id) || !productsById.has(id)) {
        fail(
          row,
          'product_id',
          'PRODUCT_NOT_FOUND',
          'No product of this branch has this id. Download the file again, or empty the cell for a new product.',
        );
        continue;
      }
      existing.set(id, [...(existing.get(id) ?? []), item]);
      continue;
    }
    if (row.cells.variant_id !== '') {
      fail(row, 'variant_id', 'VARIANT_NOT_FOUND', 'A size id needs its product id.');
      continue;
    }
    const missing = (['category', 'name'] as const).filter((c) => row.cells[c] === '');
    if (row.cells.price === '') fail(row, 'price', 'REQUIRED', 'A new product needs a price.');
    for (const column of missing) fail(row, column, 'REQUIRED', 'A new product needs this cell.');
    if (missing.length > 0) continue;
    const key = JSON.stringify([nameKey(row.cells.category), nameKey(row.cells.name)]);
    fresh.set(key, [...(fresh.get(key) ?? []), item]);
  }

  /** The one value a product's rows give for a column; blank cells do not disagree. */
  const agreed = (rows: Parsed[], column: ImportColumn, value: (p: Parsed) => unknown) => {
    let first: Parsed | undefined;
    for (const item of rows) {
      const v = value(item);
      if (v === null || v === '') continue;
      if (!first) first = item;
      else if (value(first) !== v) {
        fail(
          item.row,
          column,
          'CONFLICTING_ROWS',
          `Row ${first.row.row} of the same product says something else.`,
        );
      }
    }
    return first;
  };

  // ── New products ──
  const creates: NewProduct[] = [];
  for (const rows of fresh.values()) {
    const [head] = rows as [Parsed, ...Parsed[]];
    const category = categoryOf(head.row);
    for (const item of rows.slice(1)) categoryOf(item.row);
    const nameAr = agreed(rows, 'name_ar', (p) => p.row.cells.name_ar)?.row.cells.name_ar;
    const description = agreed(rows, 'description', (p) => p.row.cells.description)?.row.cells
      .description;
    const prescription = agreed(rows, 'requires_prescription', (p) => p.prescription)?.prescription;
    if (
      category &&
      'id' in category &&
      current.products.some(
        (p) => p.categoryId === category.id && nameKey(p.name) === nameKey(head.row.cells.name),
      )
    ) {
      fail(
        head.row,
        'name',
        'ALREADY_EXISTS',
        'This category already has a product with this name. Download the file to edit it.',
      );
      continue;
    }
    const sized = rows.some((r) => r.row.cells.variant !== '' || r.row.cells.variant_ar !== '');
    if (!sized && rows.length > 1) {
      for (const item of rows.slice(1))
        fail(item.row, 'name', 'DUPLICATE_ROW', `Row ${head.row.row} already adds this product.`);
      continue;
    }
    const names = new Set<string>();
    if (sized) {
      for (const item of rows) {
        const name = item.row.cells.variant;
        if (name === '') fail(item.row, 'variant', 'REQUIRED', 'Name the size of this row.');
        else if (names.has(nameKey(name)))
          fail(item.row, 'variant', 'DUPLICATE_SIZE_NAME', 'This size is already in the file.');
        names.add(nameKey(name));
      }
      if (rows.length > MAX_VARIANTS)
        fail(head.row, 'variant', 'TOO_MANY_SIZES', `A product has at most ${MAX_VARIANTS} sizes.`);
    }
    if (!category || rows.some((r) => r.price === null)) continue;
    const prices = rows.map((r) => r.price!);
    creates.push({
      row: head.row.row,
      category,
      name: head.row.cells.name,
      nameAr: nameAr || null,
      description: description || null,
      // With sizes each size has its own price; the product carries the lowest.
      priceMinor: prices.reduce((low, p) => (p < low ? p : low)),
      requiresPrescription: prescription ?? false,
      variants: sized
        ? rows.map((r) => ({
            row: r.row.row,
            name: r.row.cells.variant,
            nameAr: r.row.cells.variant_ar || null,
            priceMinor: r.price!,
          }))
        : [],
    });
  }

  // ── Changes to existing products ──
  const updates: ProductUpdate[] = [];
  let unchanged = 0;
  for (const [productId, rows] of existing) {
    const product = productsById.get(productId)!;
    const update: ProductUpdate = {
      productId,
      name: product.name,
      changes: [],
      data: {},
      variants: [],
    };
    const change = (
      row: ImportRow,
      field: ChangedField,
      from: string | null,
      to: string,
      size: string | null = null,
    ) => update.changes.push({ row: row.row, field, from, to, size });

    for (const column of ['name', 'name_ar', 'description'] as const) {
      const source = agreed(rows, column, (p) => p.row.cells[column]);
      if (!source) continue;
      const field = column === 'name_ar' ? 'nameAr' : column;
      const to = source.row.cells[column];
      // Spreadsheets rewrite line endings inside a cell.
      const same = (a: string | null) => (a ?? '').replace(/\r\n?/g, '\n').trim();
      if (same(to) === same(product[field])) continue;
      update.data[field] = to;
      change(source.row, field, product[field], to);
    }

    const categorySource = agreed(rows, 'category', (p) => nameKey(p.row.cells.category));
    if (categorySource) {
      // Every row that names the category is checked, not only the first.
      const refs = rows.filter((r) => r.row.cells.category !== '').map((r) => categoryOf(r.row));
      const category = refs[0];
      if (category && !('id' in category && category.id === product.categoryId)) {
        update.data.category = category;
        change(
          categorySource.row,
          'category',
          categoriesById.get(product.categoryId)!.name,
          category.name,
        );
      }
    } else {
      for (const item of rows.filter((r) => r.row.cells.category_ar !== ''))
        fail(
          item.row,
          'category_ar',
          'REQUIRED',
          'Write the category name beside its Arabic name.',
        );
    }

    const marked = agreed(rows, 'requires_prescription', (p) => p.prescription);
    if (marked && marked.prescription !== product.requiresPrescription) {
      if (marked.prescription) {
        update.data.requiresPrescription = true;
        change(marked.row, 'requiresPrescription', 'false', 'true');
      } else {
        fail(
          marked.row,
          'requires_prescription',
          'PRESCRIPTION_CLEAR_STAFF_ONLY',
          'Only platform support can remove the prescription mark.',
        );
      }
    }

    const sizesSeen = new Set<string>();
    let productRow: Parsed | undefined;
    for (const item of rows) {
      const { row } = item;
      const variantId = stripDirectionMarks(row.cells.variant_id).toLowerCase();
      const sizeCells = row.cells.variant !== '' || row.cells.variant_ar !== '';
      if (variantId === '') {
        if (sizeCells) {
          fail(
            row,
            'variant',
            'CANNOT_CHANGE_SIZES',
            'A file does not add sizes to an existing product. Keep the size id of the downloaded file.',
          );
        } else if (item.price !== null && product.variants.length > 0) {
          fail(
            row,
            'price',
            'SIZE_ID_REQUIRED',
            'This product has sizes: give the price on the row of each size.',
          );
        } else if (productRow) {
          fail(
            row,
            'product_id',
            'DUPLICATE_ROW',
            `Row ${productRow.row.row} is the same product.`,
          );
        } else {
          productRow = item;
          if (item.price !== null && item.price !== product.priceMinor) {
            update.data.priceMinor = item.price;
            change(row, 'price', product.priceMinor.toString(), item.price.toString());
          }
        }
        continue;
      }
      const variant = product.variants.find((v) => v.id === variantId);
      if (!variant) {
        fail(row, 'variant_id', 'VARIANT_NOT_FOUND', 'This product has no size with this id.');
        continue;
      }
      if (sizesSeen.has(variantId)) {
        fail(row, 'variant_id', 'DUPLICATE_ROW', 'This size is already in the file.');
        continue;
      }
      sizesSeen.add(variantId);
      const edit: ProductUpdate['variants'][number] = { variantId };
      if (row.cells.variant !== '' && row.cells.variant !== variant.name) {
        // Against today's names, so two sizes cannot swap names half way through a save.
        if (
          product.variants.some(
            (v) => v.id !== variantId && nameKey(v.name) === nameKey(row.cells.variant),
          )
        ) {
          fail(
            row,
            'variant',
            'DUPLICATE_SIZE_NAME',
            'Another size of this product has this name.',
          );
        }
        edit.name = row.cells.variant;
        change(row, 'variant', variant.name, edit.name, variant.name);
      }
      if (row.cells.variant_ar !== '' && row.cells.variant_ar !== variant.nameAr) {
        edit.nameAr = row.cells.variant_ar;
        change(row, 'variantAr', variant.nameAr, edit.nameAr, variant.name);
      }
      if (item.price !== null && item.price !== variant.priceMinor) {
        edit.priceMinor = item.price;
        change(
          row,
          'variantPrice',
          variant.priceMinor.toString(),
          item.price.toString(),
          variant.name,
        );
      }
      if (Object.keys(edit).length > 1) update.variants.push(edit);
    }
    const renamed = update.variants.flatMap((v) => (v.name ? [nameKey(v.name)] : []));
    if (new Set(renamed).size !== renamed.length) {
      fail(rows[0]!.row, 'variant', 'DUPLICATE_SIZE_NAME', 'Two sizes get the same name.');
    }
    if (update.changes.length > 0) updates.push(update);
    else unchanged += 1;
  }

  return {
    rowCount: file.rows.length,
    // Only categories something is actually put into.
    newCategories: [...newCategories.values()]
      .filter((c) =>
        [...creates.map((p) => p.category), ...updates.map((u) => u.data.category)].some(
          (ref) => ref && 'newKey' in ref && ref.newKey === c.key,
        ),
      )
      .map(({ key, name, nameAr }) => ({ key, name, nameAr })),
    creates,
    updates,
    unchanged,
    errors: errors.sort((a, b) => a.row - b.row),
  };
}
