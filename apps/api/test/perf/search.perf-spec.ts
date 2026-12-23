import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../src/generated/prisma/client.js';
import { containsEveryWord, readSearchTerms } from '../../src/platform/database/search.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { CRATER, marketplace } from '../helpers/marketplace.js';

/** T-CATALOG-006: GET /search on generated branches and products. */
const BRANCHES = Number(process.env['SEARCH_PERF_BRANCHES'] ?? 300);
const PRODUCTS = Number(process.env['SEARCH_PERF_PRODUCTS'] ?? 100_000);
const RUNS = 20;

const FOODS = [
  ['Chicken', 'دجاج'],
  ['Rice', 'أرز'],
  ['Bread', 'خبز'],
  ['Juice', 'عصير'],
  ['Coffee', 'قهوة'],
  ['Cheese', 'جبنة'],
  ['Honey', 'عسل'],
  ['Fish', 'سمك'],
  ['Dates', 'تمر'],
  ['Milk', 'حليب'],
  ['Sweets', 'حلوى'],
  ['Meat', 'لحم'],
  ['Salad', 'سلطة'],
  ['Soup', 'شوربة'],
  ['Tea', 'شاي'],
  ['Oil', 'زيت'],
] as const;
const STYLES = [
  ['grilled', 'مشوي'],
  ['fresh', 'طازج'],
  ['family', 'عائلي'],
  ['large', 'كبير'],
  ['spicy', 'حار'],
  ['classic', 'بلدي'],
  ['sweet', 'محلى'],
  ['frozen', 'مجمد'],
] as const;

/** About 100 letters, as menus have: three foods and two styles, not the product's own. */
function descriptionOf(i: number): string {
  const food = (n: number) => FOODS[(i * 5 + n * 3 + (i >> 5)) % FOODS.length]!;
  const style = (n: number) => STYLES[(i * 5 + n * 3 + (i >> 6)) % STYLES.length]!;
  // One in 5,000 names a word no product name has.
  const rare = i % 5_000 === 23 ? ' cardamom هيل' : '';
  return (
    `Served with ${food(1)[0]}, ${food(2)[0]} and ${style(1)[0]} ${food(3)[0]}${rare}. ` +
    `يقدم مع ${food(1)[1]} و${food(2)[1]} ${style(2)[1]}، يكفي شخصين`
  );
}

describe('search at size', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let prisma: PrismaService;
  let marketId: string;
  let storeIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    const ops = await world.staff('OPS_ADMIN');
    const geo = await world.geography(ops);
    marketId = geo.marketId;
    const template = await world.merchantWithStore(ops, geo);
    const store = await prisma.store.findUniqueOrThrow({ where: { id: template.storeId } });
    storeIds = [store.id, ...Array.from({ length: BRANCHES - 1 }, () => randomUUID())];
    await prisma.store.createMany({
      data: storeIds.slice(1).map((id, i) => ({
        ...store,
        id,
        name: `Branch ${i} ${FOODS[i % FOODS.length]![0]} house`,
        nameAr: `بيت ${FOODS[i % FOODS.length]![1]} ${i}`,
        latitude: CRATER.lat + (i % 50) / 2000,
      })),
    });
    await prisma.storeHours.createMany({
      data: storeIds.slice(1).flatMap((storeId) =>
        Array.from({ length: 7 }, (_, dayOfWeek) => ({
          storeId,
          dayOfWeek,
          opensMinute: 0,
          closesMinute: 1440,
        })),
      ),
    });
    const categories = storeIds.map((storeId) => ({ id: randomUUID(), storeId, name: 'Menu' }));
    await prisma.category.createMany({ data: categories });
    for (let from = 0; from < PRODUCTS; from += 5_000) {
      await prisma.product.createMany({
        data: Array.from({ length: Math.min(5_000, PRODUCTS - from) }, (_, k) => {
          const i = from + k;
          const category = categories[i % categories.length]!;
          const food = FOODS[(i * 7) % FOODS.length]!;
          const style = STYLES[(i * 3 + (i >> 4)) % STYLES.length]!;
          // One product in 5,000 carries a rare word.
          const rare = i % 5_000 === 17 ? [' saffron', ' زعفران'] : ['', ''];
          return {
            storeId: category.storeId,
            categoryId: category.id,
            name: `${style[0]} ${food[0]}${rare[0]} ${i}`,
            nameAr: `${food[1]} ${style[1]}${rare[1]} ${i}`,
            description: descriptionOf(i),
            priceMinor: BigInt(1000 + (i % 500)),
          };
        }),
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('measures the route and prints the plans', async () => {
    const { execFileSync } = await import('node:child_process');
    // Statistics of the new rows, as autovacuum would gather them (needs the owner role).
    execFileSync('psql', [
      process.env['MIGRATION_DATABASE_URL']!.split('?')[0]!,
      '-qc',
      'VACUUM ANALYZE products, stores, categories, store_hours',
    ]);
    const lines: string[] = [
      `branches ${BRANCHES}, products ${PRODUCTS} (${RUNS} runs each, after 3 warm-up)`,
    ];
    const measure = async (label: string, path: string, query: Record<string, string>) => {
      const times: number[] = [];
      let found = 0;
      for (let i = 0; i < RUNS + 3; i++) {
        const started = performance.now();
        const res = await world
          .http()
          .get(path)
          .query({ lat: CRATER.lat, lng: CRATER.lng, marketId, limit: 20, ...query })
          .expect(200);
        if (i >= 3) times.push(performance.now() - started);
        found = res.body.data.length;
      }
      times.sort((a, b) => a - b);
      const at = (p: number) => times[Math.ceil(p * times.length) - 1]!.toFixed(0);
      lines.push(`${label}: p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, ${found} results`);
    };
    await measure('GET /stores (baseline, same branches)', '/api/v1/stores', {});
    const queries = [
      ['rare word', 'saffron'],
      ['rare Arabic word', 'زعفران'],
      ['common word', 'chicken'],
      ['two common words', 'دجاج مشوي'],
      ['two letters', 'شا'],
      ['store name', 'house'],
      ['rare word of descriptions', 'cardamom'],
      ['common word of descriptions', 'served'],
      ['nothing', 'qqqqq'],
    ] as const;
    for (const [label, q] of queries) {
      await measure(`GET /search ${label} "${q}"`, '/api/v1/search', { q });
    }
    for (const q of ['saffron', 'دجاج مشوي']) {
      const terms = await readSearchTerms(prisma, q);
      const words = containsEveryWord(Prisma.sql`p.search_details`, terms.words);
      const plan = await prisma.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT DISTINCT p.store_id FROM products p
          JOIN categories c ON c.id = p.category_id AND c.is_active
         WHERE p.store_id = ANY(${storeIds}::uuid[])
           AND p.deleted_at IS NULL AND p.is_active AND p.is_available AND ${words}`;
      lines.push(
        `\nEXPLAIN stores selling "${q}":`,
        ...plan.map((r) => r['QUERY PLAN'].replace(/'\{[^}]{80,}\}'/g, "'{…}'")),
      );
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  });
});
