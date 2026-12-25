import { readImportFile } from './import-file.js';
import { type CurrentCatalog, planImport } from './import-plan.js';

const DRINKS = '00000000-0000-7000-8000-000000000001';
const JUICE = '00000000-0000-7000-8000-000000000002';
const PIZZA = '00000000-0000-7000-8000-000000000003';
const SMALL = '00000000-0000-7000-8000-000000000004';
const LARGE = '00000000-0000-7000-8000-000000000005';

const current: CurrentCatalog = {
  categories: [{ id: DRINKS, name: 'Drinks', nameAr: 'مشروبات' }],
  products: [
    {
      id: JUICE,
      categoryId: DRINKS,
      name: 'Juice',
      nameAr: 'عصير',
      description: 'Fresh',
      priceMinor: 50000n,
      requiresPrescription: true,
      variants: [],
    },
    {
      id: PIZZA,
      categoryId: DRINKS,
      name: 'Pizza',
      nameAr: null,
      description: null,
      priceMinor: 100000n,
      requiresPrescription: false,
      variants: [
        { id: SMALL, name: 'Small', nameAr: null, priceMinor: 100000n },
        { id: LARGE, name: 'Large', nameAr: null, priceMinor: 200000n },
      ],
    },
  ],
};

const HEADER =
  'product_id,variant_id,category,category_ar,name,name_ar,description,variant,variant_ar,price,requires_prescription';
const plan = (...rows: string[]) =>
  planImport(readImportFile(Buffer.from([HEADER, ...rows].join('\n'))), current, 2);
const codes = (...rows: string[]) => plan(...rows).errors.map((e) => `${e.row}:${e.code}`);

describe('catalogue import plan (T-CATALOG-007)', () => {
  it('changes nothing for blank cells, equal values and products the file leaves out', () => {
    const result = plan(`${JUICE},,,,,,,,,,`, `${PIZZA},${SMALL},Drinks,,Pizza,,,Small,,1000,no`);
    expect(result).toMatchObject({ creates: [], updates: [], unchanged: 2, errors: [] });
  });

  it('lists old and new values, and only what differs', () => {
    const result = plan(
      `${JUICE},,Cold,,Orange juice,,,,,600,yes`,
      `${PIZZA},${LARGE},,,,,,Big,,2500,`,
    );
    expect(result.errors).toEqual([]);
    expect(result.newCategories).toEqual([{ key: 'cold', name: 'Cold', nameAr: null }]);
    expect(result.updates.flatMap((u) => u.changes)).toEqual([
      { row: 2, field: 'name', from: 'Juice', to: 'Orange juice', size: null },
      { row: 2, field: 'category', from: 'Drinks', to: 'Cold', size: null },
      { row: 2, field: 'price', from: '50000', to: '60000', size: null },
      { row: 3, field: 'variant', from: 'Large', to: 'Big', size: 'Large' },
      { row: 3, field: 'variantPrice', from: '200000', to: '250000', size: 'Large' },
    ]);
  });

  it('builds a new product with its sizes, priced from its rows', () => {
    const result = plan(
      ',,Drinks,,Tea,شاي,,Cup,,150,',
      ',,drinks,,tea,,Hot,Pot,,600,yes',
      ',,New,جديد,Cake,,,,,0,',
    );
    expect(result.errors).toEqual([]);
    expect(result.creates).toMatchObject([
      {
        name: 'Tea',
        nameAr: 'شاي',
        description: 'Hot',
        priceMinor: 15000n,
        requiresPrescription: true,
        category: { id: DRINKS },
        variants: [
          { name: 'Cup', priceMinor: 15000n },
          { name: 'Pot', priceMinor: 60000n },
        ],
      },
      { name: 'Cake', category: { newKey: 'new' }, variants: [] },
    ]);
    expect(result.newCategories).toEqual([{ key: 'new', name: 'New', nameAr: 'جديد' }]);
  });

  it('refuses a new product whose name its category already has, and never matches by name', () => {
    const result = plan(',,drinks,,JUICE,,,,,500,');
    expect(result.errors).toMatchObject([{ row: 2, column: 'name', code: 'ALREADY_EXISTS' }]);
    expect(result.updates).toEqual([]);
  });

  it('keeps the rules: the prescription mark, the sizes and the category names', () => {
    expect(codes(`${JUICE},,,,,,,,,,no`)).toEqual(['2:PRESCRIPTION_CLEAR_STAFF_ONLY']);
    expect(codes(`${JUICE},,,,,,,Large,,,`)).toEqual(['2:CANNOT_CHANGE_SIZES']);
    expect(codes(`${PIZZA},,,,,,,Family,,3000,`)).toEqual(['2:CANNOT_CHANGE_SIZES']);
    expect(codes(`${PIZZA},,,,,,,,,3000,`)).toEqual(['2:SIZE_ID_REQUIRED']);
    expect(codes(`${PIZZA},${JUICE},,,,,,,,3000,`)).toEqual(['2:VARIANT_NOT_FOUND']);
    expect(codes(`${PIZZA},${SMALL},,,,,,Large,,,`)).toEqual(['2:DUPLICATE_SIZE_NAME']);
    expect(codes(`${JUICE},,Drinks,أخرى,,,,,,,`)).toEqual(['2:CATEGORY_CANNOT_BE_RENAMED']);
    expect(codes(`00000000-0000-7000-8000-0000000000ff,,,,,,,,,1,`)).toEqual([
      '2:PRODUCT_NOT_FOUND',
    ]);
  });

  it('names every problem with its row and column', () => {
    const result = plan(
      `,,,,${'x'.repeat(151)},,,,,abc,maybe`,
      ',,Drinks,,Water,,,,,,',
      ',,Drinks,,Cola,,,,,100,',
      ',,Drinks,,cola,,,,,200,',
      `${JUICE},,,,A,,,,,,`,
      `${JUICE},,,,B,,,,,,`,
      ',,Drinks,,Soup,,,Bowl,,100,',
      ',,Drinks,,Soup,,,,,200,',
    );
    expect(result.errors.map((e) => `${e.row}:${e.column}:${e.code}`)).toEqual([
      '2:name:TOO_LONG',
      '2:price:INVALID_AMOUNT',
      '2:requires_prescription:INVALID_YES_NO',
      '2:category:REQUIRED',
      '3:price:REQUIRED',
      '5:name:DUPLICATE_ROW',
      '7:name:CONFLICTING_ROWS',
      '7:product_id:DUPLICATE_ROW',
      '9:variant:REQUIRED',
    ]);
  });
});
