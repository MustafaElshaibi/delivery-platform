/**
 * Object storage port (T-STORAGE-001, ADR-0022). Business modules use this interface only; the
 * S3 adapter is the one implementation, so any S3-compatible store (SeaweedFS by the owner's
 * decision, or another) is a configuration change. No SDK type crosses this boundary.
 */
export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');

export type BucketKind = 'public' | 'private';

export interface ObjectHead {
  sizeBytes: number;
  contentType: string | null;
  lastModified: Date | null;
}

export interface ObjectStorage {
  /** False when STORAGE_ENDPOINT is not set: callers answer 503 STORAGE_NOT_CONFIGURED. */
  readonly configured: boolean;
  /** The bucket name of a kind (from configuration). */
  bucket(kind: BucketKind): string;
  put(kind: BucketKind, key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** The whole object, or null if it does not exist. Refuses objects above `maxBytes`. */
  getBytes(kind: BucketKind, key: string, maxBytes: number): Promise<Uint8Array | null>;
  head(kind: BucketKind, key: string): Promise<ObjectHead | null>;
  delete(kind: BucketKind, key: string): Promise<void>;
  /**
   * A URL the client PUTs the bytes to. The exact size is signed (a different size is refused by
   * the store); the type is checked again when the upload is completed.
   */
  presignPut(
    kind: BucketKind,
    key: string,
    input: { contentType: string; sizeBytes: number; expiresInSeconds: number },
  ): Promise<string>;
  /** A short-lived URL to read a private object. */
  presignGet(
    kind: BucketKind,
    key: string,
    input: { expiresInSeconds: number; downloadName?: string },
  ): Promise<string>;
  /** The permanent URL of an object in the public bucket (read-only to everyone). */
  publicUrl(key: string): string;
  /** Keys under `prefix` last modified before `before` (cleanup), at most `limit`. */
  listOlderThan(kind: BucketKind, prefix: string, before: Date, limit: number): Promise<string[]>;
  /** Reachability of both buckets (admin status, never readiness). */
  health(): Promise<{ reachable: boolean; detail: string }>;
}
