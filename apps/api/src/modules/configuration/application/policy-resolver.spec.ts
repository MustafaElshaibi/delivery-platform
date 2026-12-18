import type { PrismaService } from '../../../platform/database/prisma.service.js';
import { countrySubjectId, PLATFORM_SUBJECT } from '../domain/policy-registry.js';
import { PolicyResolver } from './policy-resolver.js';

/** resolveMany: one query, and each context only sees the revisions of its own subjects. */
describe('PolicyResolver.resolveMany', () => {
  const rows = [
    { scope: 'PLATFORM', subjectId: PLATFORM_SUBJECT, value: { days: 40 } },
    { scope: 'COUNTRY', subjectId: countrySubjectId('YE'), value: { days: 20 } },
    { scope: 'MARKET', subjectId: 'own', value: { days: 10 } },
    { scope: 'MARKET', subjectId: 'removed', value: null },
  ];

  it('applies market over country over platform, per context, with one query', async () => {
    let queries = 0;
    const db = {
      $queryRaw: () => {
        queries += 1;
        return Promise.resolve(rows);
      },
    } as unknown as PrismaService;
    const resolver = new PolicyResolver(db, undefined!, undefined!, undefined!);

    const resolved = await resolver.resolveMany('retention.courier_location_pings', [
      {},
      { marketId: 'own', countryCode: 'YE' },
      { marketId: 'removed', countryCode: 'YE' },
      { marketId: 'plain', countryCode: 'SA' },
    ]);

    expect(resolved.map((r) => [r.value?.days, r.source?.scope])).toEqual([
      [40, 'PLATFORM'],
      [10, 'MARKET'],
      [20, 'COUNTRY'],
      [40, 'PLATFORM'],
    ]);
    expect(queries).toBe(1);
  });
});
