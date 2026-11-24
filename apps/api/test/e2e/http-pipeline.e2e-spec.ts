import { Body, Controller, Get, type INestApplication, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsString, Max, Min, MinLength, ValidateNested } from 'class-validator';
import request from 'supertest';
import { DomainError } from '../../src/common/errors/domain-error.js';
import { Public } from '../../src/platform/http/public.decorator.js';
import { createTestApp } from '../helpers/create-test-app.js';

class ProbeItemDto {
  @IsInt()
  @Min(1)
  @Max(50)
  quantity!: number;
}

class ProbeBodyDto {
  @IsString()
  @MinLength(2)
  name!: string;

  @ValidateNested({ each: true })
  @Type(() => ProbeItemDto)
  items!: ProbeItemDto[];
}

/** Test-only routes that exercise the global pipeline. Never registered in production code. */
@Public()
@Controller('__probe')
class ProbeController {
  @Post('echo')
  echo(@Body() body: ProbeBodyDto) {
    return { name: body.name, count: body.items.length };
  }

  @Get('domain-conflict')
  conflict() {
    throw new DomainError('CONFLICT', 'ORDER_STATE_CONFLICT', 'The order cannot be changed.');
  }

  @Get('crash')
  crash() {
    throw new Error('db password=hunter2 leaked?');
  }
}

const UUID = /^[0-9a-f-]{36}$/;

describe('HTTP pipeline (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp([ProbeController]);
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health/live returns the success envelope', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
    expect(res.body).toEqual({
      success: true,
      data: { status: 'ok' },
      meta: { requestId: expect.stringMatching(UUID) },
    });
    expect(res.headers['x-request-id']).toBe(res.body.meta.requestId);
  });

  it('propagates a valid inbound x-request-id and replaces an invalid one', async () => {
    const id = '0195f3c2-7a2b-7c1d-8e9f-0123456789ab';
    const ok = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('x-request-id', id);
    expect(ok.headers['x-request-id']).toBe(id);
    expect(ok.body.meta.requestId).toBe(id);

    const bad = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('x-request-id', 'not-a-uuid <script>alert(1)</script>');
    expect(bad.headers['x-request-id']).toMatch(UUID);
  });

  it('unknown routes return a 404 error envelope without echoing the path', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/does-not-exist').expect(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: expect.any(String), details: [] },
      meta: { requestId: expect.stringMatching(UUID) },
    });
    expect(res.body.error.message).not.toContain('does-not-exist');
  });

  it('protected routes require a valid access token (UNAUTHENTICATED)', async () => {
    const missing = await request(app.getHttpServer()).get('/api/v1/me').expect(401);
    expect(missing.body.error.code).toBe('UNAUTHENTICATED');
    const forged = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.')
      .expect(401);
    expect(forged.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('routes outside /api/v1 are not served', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(404);
  });

  it('validation failures return VALIDATION_FAILED with field details', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/__probe/echo')
      .send({ name: 'x', items: [{ quantity: 0 }], price: 1 })
      .expect(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const fields = res.body.error.details.map((d: { field: string }) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['name', 'items[0].quantity', 'price']));
  });

  it('valid bodies pass validation and are enveloped', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/__probe/echo')
      .send({ name: 'ok', items: [{ quantity: 2 }] })
      .expect(201);
    expect(res.body).toMatchObject({ success: true, data: { name: 'ok', count: 1 } });
  });

  it('malformed JSON returns MALFORMED_JSON', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/__probe/echo')
      .set('content-type', 'application/json')
      .send('{"name": "x",')
      .expect(400);
    expect(res.body.error.code).toBe('MALFORMED_JSON');
  });

  it('oversized bodies return PAYLOAD_TOO_LARGE', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/__probe/echo')
      .send({ name: 'x'.repeat(200_000), items: [] })
      .expect(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('domain errors map to their status and stable code', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/__probe/domain-conflict')
      .expect(409);
    expect(res.body.error).toEqual({
      code: 'ORDER_STATE_CONFLICT',
      message: 'The order cannot be changed.',
      details: [],
    });
  });

  it('unexpected errors return INTERNAL_ERROR without leaking details', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/__probe/crash').expect(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(JSON.stringify(res.body)).not.toContain('stack');
  });

  it('sets security headers and hides x-powered-by', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('CORS allows configured origins only', async () => {
    const allowed = await request(app.getHttpServer())
      .options('/api/v1/health/live')
      .set('Origin', 'http://localhost:3001')
      .set('Access-Control-Request-Method', 'GET');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3001');

    const denied = await request(app.getHttpServer())
      .options('/api/v1/health/live')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});
