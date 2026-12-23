import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

/**
 * A new market offers no store type until an administrator enables one (ADR-0046). Test worlds do
 * what Operations would, through the real API.
 */
export async function offerStoreTypes(
  app: INestApplication,
  auth: { Authorization: string },
  marketId: string,
  codes: string[] = ['RESTAURANT', 'GROCERY'],
): Promise<void> {
  const http = () => request(app.getHttpServer());
  const list = await http().get('/api/v1/admin/store-types').set(auth).expect(200);
  for (const code of codes) {
    const type = (list.body.data as { id: string; code: string }[]).find((t) => t.code === code)!;
    await http()
      .put(`/api/v1/admin/store-types/${type.id}/markets/${marketId}`)
      .set(auth)
      .send({ enabled: true })
      .expect(200);
  }
}
