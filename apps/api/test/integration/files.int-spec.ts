import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { UploadCleanup } from '../../src/modules/files/application/upload-cleanup.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../src/platform/storage/object-storage.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { runFileRemovals } from '../helpers/file-removal.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/** A real 1×1 PNG (signature, IHDR, IDAT, IEND): images are parsed and cleaned at completion. */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const PDF = new TextEncoder().encode('%PDF-1.7\n% courier licence scan\n%%EOF\n');
const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>'.padEnd(128, ' '));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * T-STORAGE-001 (ADR-0022) against real PostgreSQL and the S3-compatible store from compose.yaml
 * (SeaweedFS): the upload is checked before use, public and private files are reachable only as
 * intended, and leftovers are cleaned up.
 */
describe('Files on S3-compatible storage (real API + PostgreSQL + SeaweedFS)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let storage: ObjectStorage;
  let world: ReturnType<typeof marketplace>;
  let admin: Auth;
  let ops: Auth;
  let finance: Auth;
  let courierA: { userId: string; auth: Auth };
  let courierB: { userId: string; auth: Auth };
  const http = () => world.http();

  const start = (auth: Auth, body: object) =>
    http().post('/api/v1/files/uploads').set(auth).send(body);
  const complete = (auth: Auth, id: string) =>
    http().post(`/api/v1/files/${id}/complete`).set(auth).send({});
  const view = (auth: Auth, id: string) => http().get(`/api/v1/files/${id}`).set(auth);
  const putBytes = (
    ticket: { uploadUrl: string; headers: Record<string, string> },
    bytes: Uint8Array,
  ) => fetch(ticket.uploadUrl, { method: 'PUT', body: bytes, headers: ticket.headers });

  /** Start, upload and complete; returns the completed file. */
  async function upload(auth: Auth, purpose: string, contentType: string, bytes: Uint8Array) {
    const ticket = (
      await start(auth, {
        purpose,
        contentType,
        sizeBytes: bytes.byteLength,
        fileName: 'a/b/x.bin',
      }).expect(201)
    ).body.data;
    expect((await putBytes(ticket, bytes)).status).toBe(200);
    return (await complete(auth, ticket.fileId).expect(200)).body.data as {
      id: string;
      url: string;
      status: string;
      sha256: string;
      isPublic: boolean;
      originalName: string;
    };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    storage = app.get<ObjectStorage>(OBJECT_STORAGE);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    admin = await world.superAdmin();
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    const geo = await world.geography(ops);
    courierA = await world.courier(ops, geo.cityId);
    courierB = await world.courier(ops, geo.cityId);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a branding image is checked, stored once and public to everyone at a fixed URL', async () => {
    const file = await upload(admin, 'BRANDING_ASSET', 'image/png', PNG);
    expect(file).toMatchObject({
      status: 'READY',
      isPublic: true,
      sha256: sha(PNG),
      originalName: 'x.bin',
    });
    const anonymous = await fetch(file.url);
    expect(anonymous.status).toBe(200);
    expect(new Uint8Array(await anonymous.arrayBuffer())).toEqual(PNG);
    // Nothing is left under pending/, and the upload is audited.
    expect(await storage.head('private', `pending/${file.id}`)).toBeNull();
    expect(
      await prisma.auditLog.count({ where: { action: 'file.uploaded', resourceId: file.id } }),
    ).toBe(1);
    // The public bucket can be read object by object, never listed or written anonymously.
    const bucketUrl = file.url.slice(0, file.url.lastIndexOf('/branding/'));
    expect((await fetch(`${bucketUrl}?list-type=2`)).status).toBe(403);
    expect(
      (await fetch(`${bucketUrl}/branding/evil.png`, { method: 'PUT', body: 'x' })).status,
    ).toBe(403);
  });

  it('only branding.manage may upload branding; only couriers upload their documents', async () => {
    for (const auth of [ops, finance, courierA.auth]) {
      const res = await start(auth, {
        purpose: 'BRANDING_ASSET',
        contentType: 'image/png',
        sizeBytes: 10,
      });
      expect([res.status, res.body.error.code]).toEqual([403, 'FORBIDDEN']);
    }
    const staff = await start(admin, {
      purpose: 'COURIER_DOCUMENT',
      contentType: 'application/pdf',
      sizeBytes: 10,
    });
    expect([staff.status, staff.body.error.code]).toEqual([403, 'FORBIDDEN']);
  });

  it('a courier document is private: its owner and Operations (audited) get a short-lived URL', async () => {
    const file = await upload(courierA.auth, 'COURIER_DOCUMENT', 'application/pdf', PDF);
    expect(file.isPublic).toBe(false);
    const own = (await view(courierA.auth, file.id).expect(200)).body.data;
    expect(own.urlExpiresAt).not.toBeNull();
    const signed = await fetch(own.url);
    // A private file is never kept by a browser cache (ASVS 14.3.2).
    expect(signed.headers.get('cache-control')).toBe('no-store');
    expect(signed.status).toBe(200);
    expect(new Uint8Array(await signed.arrayBuffer())).toEqual(PDF);
    // The same object without a signature is refused.
    expect((await fetch(own.url.split('?')[0]!)).status).toBe(403);
    // Another courier and Finance cannot even learn it exists.
    expect((await view(courierB.auth, file.id)).status).toBe(404);
    expect((await view(finance, file.id)).status).toBe(404);
    // Operations can, and that exceptional access is audited (D-023); the owner's is not.
    expect((await view(ops, file.id)).status).toBe(200);
    expect(
      await prisma.auditLog.count({ where: { action: 'file.viewed', resourceId: file.id } }),
    ).toBe(1);
  });

  it('refuses wrong types, sizes and contents, and a size other than the signed one', async () => {
    const svg = await start(admin, {
      purpose: 'BRANDING_ASSET',
      contentType: 'image/svg+xml',
      sizeBytes: 100,
    });
    expect([svg.status, svg.body.error.code]).toEqual([400, 'FILE_TYPE_NOT_ALLOWED']);
    const big = await start(admin, {
      purpose: 'BRANDING_ASSET',
      contentType: 'image/png',
      sizeBytes: 3 * 1024 * 1024,
    });
    expect([big.status, big.body.error.code]).toEqual([400, 'FILE_TOO_LARGE']);

    // HTML declared as PNG: the store accepts the bytes, the API refuses them and removes them.
    const fake = (
      await start(admin, {
        purpose: 'BRANDING_ASSET',
        contentType: 'image/png',
        sizeBytes: HTML.byteLength,
      }).expect(201)
    ).body.data;
    expect((await putBytes(fake, HTML)).status).toBe(200);
    const refused = await complete(admin, fake.fileId);
    expect([refused.status, refused.body.error.code]).toEqual([422, 'FILE_CONTENT_REJECTED']);
    expect(await storage.head('private', `pending/${fake.fileId as string}`)).toBeNull();
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { id: fake.fileId } })).status).toBe(
      'REJECTED',
    );
    expect((await complete(admin, fake.fileId)).body.error.code).toBe('UPLOAD_NOT_PENDING');

    // The store itself refuses a body of another size than the one signed.
    const sized = (
      await start(admin, {
        purpose: 'BRANDING_ASSET',
        contentType: 'image/png',
        sizeBytes: PNG.byteLength,
      }).expect(201)
    ).body.data;
    expect((await putBytes(sized, Uint8Array.from([...PNG, 1, 2, 3]))).status).toBe(403);
    expect((await complete(admin, sized.fileId)).body.error.code).toBe('UPLOAD_MISSING');
  });

  it('only the uploader completes, and only within the upload window', async () => {
    const ticket = (
      await start(admin, {
        purpose: 'BRANDING_ASSET',
        contentType: 'image/png',
        sizeBytes: PNG.byteLength,
      }).expect(201)
    ).body.data;
    expect((await putBytes(ticket, PNG)).status).toBe(200);
    expect((await complete(await world.superAdmin(), ticket.fileId)).status).toBe(200); // same world admin
    const other = (
      await start(courierA.auth, {
        purpose: 'COURIER_DOCUMENT',
        contentType: 'application/pdf',
        sizeBytes: PDF.byteLength,
      }).expect(201)
    ).body.data;
    expect((await putBytes(other, PDF)).status).toBe(200);
    expect((await complete(courierB.auth, other.fileId)).status).toBe(404);
    await prisma.$executeRaw`
      UPDATE stored_files SET upload_expires_at = now() - interval '1 minute' WHERE id = ${other.fileId as string}::uuid`;
    expect((await complete(courierA.auth, other.fileId)).body.error.code).toBe('UPLOAD_EXPIRED');
  });

  it('the owner deletes a file: its bytes go, the record stays and cannot be rewritten', async () => {
    const file = await upload(courierA.auth, 'COURIER_DOCUMENT', 'application/pdf', PDF);
    expect((await http().delete(`/api/v1/files/${file.id}`).set(courierB.auth)).status).toBe(404);
    await http().delete(`/api/v1/files/${file.id}`).set(courierA.auth).expect(200);
    expect((await view(courierA.auth, file.id)).status).toBe(404);
    const objectKey = (await prisma.storedFile.findUniqueOrThrow({ where: { id: file.id } }))
      .objectKey;
    await runFileRemovals(app, file.id);
    expect(await storage.head('private', objectKey)).toBeNull();
    // Database guards: the runtime role cannot delete rows, facts and final states are fixed.
    await expect(
      prisma.$executeRaw`DELETE FROM stored_files WHERE id = ${file.id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE stored_files SET status = 'READY' WHERE id = ${file.id}::uuid`,
    ).rejects.toThrow(/final/);
    const ready = await upload(admin, 'BRANDING_ASSET', 'image/png', PNG);
    await expect(
      prisma.$executeRaw`UPDATE stored_files SET object_key = 'branding/x.png' WHERE id = ${ready.id}::uuid`,
    ).rejects.toThrow();
  });

  it('cleanup expires unfinished uploads and removes leftover pending objects', async () => {
    const ticket = (
      await start(admin, {
        purpose: 'BRANDING_ASSET',
        contentType: 'image/png',
        sizeBytes: PNG.byteLength,
      }).expect(201)
    ).body.data;
    expect((await putBytes(ticket, PNG)).status).toBe(200);
    const cleanup = new UploadCleanup(prisma, storage);
    // Now: still inside the window, nothing to do for this upload.
    await cleanup.run();
    expect(
      (await prisma.storedFile.findUniqueOrThrow({ where: { id: ticket.fileId } })).status,
    ).toBe('PENDING');
    // Two hours later: the row expires and the leftover object goes.
    const result = await cleanup.run(new Date(Date.now() + 2 * 3600_000));
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(
      (await prisma.storedFile.findUniqueOrThrow({ where: { id: ticket.fileId } })).status,
    ).toBe('EXPIRED');
    expect(await storage.head('private', `pending/${ticket.fileId as string}`)).toBeNull();
  });

  it('administrators see whether storage is reachable, without keys or addresses', async () => {
    const res = await http().get('/api/v1/admin/system/storage').set(ops).expect(200);
    expect(res.body.data).toMatchObject({ configured: true, reachable: true });
    expect(JSON.stringify(res.body.data)).not.toMatch(/8333|127\.0\.0\.1|KEY/i);
    expect((await http().get('/api/v1/admin/system/storage').set(courierA.auth)).status).toBe(403);
  });
});
