import { randomInt } from 'node:crypto';
import type { Test } from 'supertest';

type Http = () => {
  get(url: string): Test;
  post(url: string): Test;
  patch(url: string): Test;
};
type Auth = Record<string, string>;

/**
 * D-004 hierarchy for tests: countries are seeded INACTIVE reference data, so a test activates
 * the one it needs (idempotent) and creates its own region (unique code per run).
 */
export async function activeCountry(http: Http, auth: Auth, code = 'YE'): Promise<string> {
  const list = await http().get('/api/v1/admin/geo/countries').set(auth).expect(200);
  const country = (list.body.data as { code: string; status: string }[]).find(
    (c) => c.code === code,
  );
  if (!country) throw new Error(`country ${code} is not seeded`);
  if (country.status !== 'ACTIVE') {
    await http()
      .patch(`/api/v1/admin/geo/countries/${code}`)
      .set(auth)
      .send({ reason: 'test step', status: 'ACTIVE' })
      .expect(200);
  }
  return code;
}

export async function newRegion(
  http: Http,
  auth: Auth,
  options: { countryCode?: string; status?: 'ACTIVE' | 'INACTIVE' } = {},
): Promise<string> {
  const countryCode = options.countryCode ?? 'YE';
  if ((options.status ?? 'ACTIVE') === 'ACTIVE') await activeCountry(http, auth, countryCode);
  const res = await http()
    .post(`/api/v1/admin/geo/countries/${countryCode}/regions`)
    .set(auth)
    .send({
      code: `r-${randomInt(0, 1e9)}`,
      nameEn: 'Aden',
      nameAr: 'عدن',
      status: options.status ?? 'ACTIVE',
    })
    .expect(201);
  return res.body.data.id as string;
}
