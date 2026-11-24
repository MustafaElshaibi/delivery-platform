import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';

describe('Readiness probe (real PostgreSQL + Redis)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reports ready when PostgreSQL and Redis are reachable', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
    expect(res.body).toMatchObject({
      success: true,
      data: { status: 'ok', checks: { database: 'up', redis: 'up' } },
    });
  });

  it('returns 503 SERVICE_UNAVAILABLE when a dependency is down', async () => {
    const redis = app.get(RedisService);
    const original = redis.ping.bind(redis);
    redis.ping = async () => {
      throw new Error('connection refused');
    };
    try {
      const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(503);
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([
          { field: 'database', issue: 'up' },
          { field: 'redis', issue: 'down' },
        ]),
      );
    } finally {
      redis.ping = original;
    }
  });
});
