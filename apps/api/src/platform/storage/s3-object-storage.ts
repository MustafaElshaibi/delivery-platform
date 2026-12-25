import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import type { BucketKind, ObjectHead, ObjectStorage } from './object-storage.js';

const notConfigured = () => new Error('object storage is not configured (STORAGE_ENDPOINT)');

function isMissing(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
}

/**
 * S3 adapter (T-STORAGE-001, ADR-0022). Two clients with the same keys:
 *  - `internal` talks to STORAGE_ENDPOINT (inside the deployment);
 *  - `signer` only signs URLs for STORAGE_PUBLIC_URL, the host browsers and apps use. A presigned
 *    URL is valid only for the host it was signed for, so the proxy must keep the Host header.
 * Path-style addressing (bucket in the path) works with every S3-compatible store. Checksums are
 * sent only when an operation requires them: newer SDK defaults add checksum parameters to
 * presigned URLs that S3-compatible stores may reject (seen with SeaweedFS 4.55).
 */
@Injectable()
export class S3ObjectStorage implements ObjectStorage, OnModuleDestroy {
  readonly configured: boolean;
  private readonly internal: S3Client | null;
  private readonly signer: S3Client | null;
  private readonly publicBase: string;

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {
    this.configured = Boolean(env.STORAGE_ENDPOINT);
    const publicUrl = env.STORAGE_PUBLIC_URL ?? env.STORAGE_ENDPOINT ?? '';
    this.publicBase = publicUrl.replace(/\/+$/, '');
    if (!this.configured) {
      this.internal = null;
      this.signer = null;
      return;
    }
    const base: S3ClientConfig = {
      region: env.STORAGE_REGION,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: env.STORAGE_ACCESS_KEY ?? '',
        secretAccessKey: env.STORAGE_SECRET_KEY ?? '',
      },
    };
    this.internal = new S3Client({ ...base, endpoint: env.STORAGE_ENDPOINT, maxAttempts: 3 });
    this.signer = new S3Client({ ...base, endpoint: publicUrl });
  }

  onModuleDestroy(): void {
    this.internal?.destroy();
    this.signer?.destroy();
  }

  bucket(kind: BucketKind): string {
    return kind === 'public' ? this.env.STORAGE_PUBLIC_BUCKET : this.env.STORAGE_PRIVATE_BUCKET;
  }

  private client(): S3Client {
    if (!this.internal) throw notConfigured();
    return this.internal;
  }

  async put(kind: BucketKind, key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.client().send(
      new PutObjectCommand({
        Bucket: this.bucket(kind),
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.byteLength,
      }),
    );
  }

  async getBytes(kind: BucketKind, key: string, maxBytes: number): Promise<Uint8Array | null> {
    try {
      const res = await this.client().send(
        new GetObjectCommand({ Bucket: this.bucket(kind), Key: key }),
      );
      if ((res.ContentLength ?? 0) > maxBytes) {
        res.Body?.transformToWebStream()
          .cancel()
          .catch(() => undefined);
        throw new Error(`object ${key} is larger than ${maxBytes} bytes`);
      }
      const bytes = await res.Body!.transformToByteArray();
      if (bytes.byteLength > maxBytes) throw new Error(`object ${key} is larger than ${maxBytes}`);
      return bytes;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async head(kind: BucketKind, key: string): Promise<ObjectHead | null> {
    try {
      const res = await this.client().send(
        new HeadObjectCommand({ Bucket: this.bucket(kind), Key: key }),
      );
      return {
        sizeBytes: res.ContentLength ?? 0,
        contentType: res.ContentType ?? null,
        lastModified: res.LastModified ?? null,
      };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async delete(kind: BucketKind, key: string): Promise<void> {
    await this.client().send(new DeleteObjectCommand({ Bucket: this.bucket(kind), Key: key }));
  }

  async presignPut(
    kind: BucketKind,
    key: string,
    input: { contentType: string; sizeBytes: number; expiresInSeconds: number },
  ): Promise<string> {
    if (!this.signer) throw notConfigured();
    return getSignedUrl(
      this.signer,
      new PutObjectCommand({
        Bucket: this.bucket(kind),
        Key: key,
        ContentType: input.contentType,
        ContentLength: input.sizeBytes,
      }),
      { expiresIn: input.expiresInSeconds },
    );
  }

  async presignGet(
    kind: BucketKind,
    key: string,
    input: { expiresInSeconds: number; downloadName?: string },
  ): Promise<string> {
    if (!this.signer) throw notConfigured();
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.bucket(kind),
        Key: key,
        // A signed link is a private file: the browser must not keep a copy (ASVS 14.3.2).
        ResponseCacheControl: 'no-store',
        ...(input.downloadName
          ? {
              ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(
                input.downloadName,
              )}`,
            }
          : {}),
      }),
      { expiresIn: input.expiresInSeconds },
    );
  }

  publicUrl(key: string): string {
    const path = key.split('/').map(encodeURIComponent).join('/');
    return `${this.publicBase}/${this.env.STORAGE_PUBLIC_BUCKET}/${path}`;
  }

  async listOlderThan(
    kind: BucketKind,
    prefix: string,
    before: Date,
    limit: number,
  ): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client().send(
        new ListObjectsV2Command({
          Bucket: this.bucket(kind),
          Prefix: prefix,
          ContinuationToken: token,
          MaxKeys: 1000,
        }),
      );
      for (const o of page.Contents ?? []) {
        if (o.Key && o.LastModified && o.LastModified < before) keys.push(o.Key);
        if (keys.length >= limit) return keys;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async health(): Promise<{ reachable: boolean; detail: string }> {
    if (!this.internal) return { reachable: false, detail: 'not configured' };
    try {
      for (const kind of ['public', 'private'] as const) {
        await this.internal.send(new HeadBucketCommand({ Bucket: this.bucket(kind) }));
      }
      return { reachable: true, detail: 'both buckets reachable' };
    } catch (error) {
      const name = (error as { name?: string }).name ?? 'error';
      return { reachable: false, detail: `bucket check failed: ${name}` };
    }
  }
}
