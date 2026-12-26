# ADR-0022: Object storage on SeaweedFS behind one S3 port

- **Status:** Accepted (session 28, T-STORAGE-001)
- **Decision sources:**
  - **Object storage, session 28:** S3-compatible storage behind one abstraction, public media separate from private documents, private files only through authorization and short-lived presigned URLs, validation, safe keys, metadata in PostgreSQL, deployable on topologies A, B and C.
  - **The owner's choice of SeaweedFS** (session 28). The open-source MinIO server it replaces is archived (GitHub `minio/minio`, last release `RELEASE.2025-10-15T17-29-55Z`), and MinIO's free "AIStor Free" licence forbids production and commercial use.

## Decision

1. **Store:** SeaweedFS 4.55 (`chrislusf/seaweedfs`, Apache-2.0), one `weed server -s3` process.
   - The app's key pair comes from the environment. With a key configured, anonymous requests are refused unless a bucket policy allows them.
   - Dev Compose publishes S3 only on `127.0.0.1:8333`.
   - Two settings were needed:
     - `-ip.bind=0.0.0.0` inside the container, because `-ip` alone binds S3 to the container's loopback;
     - `-volume.max=0`, because the default cap of 8 volumes was used up by a single bucket.
     - Image cleaning (amended 2026-11-30, session 29, T-CATALOG-003): every image is rewritten at completion without metadata that can identify people or places (JPEG EXIF/XMP/IPTC/comments, PNG text and time chunks, WebP EXIF/XMP), keeping what rendering needs (JPEG orientation as a minimal EXIF, ICC profiles, transparency, gamma), and refused above 8192 px a side or 50 MP. Pure TypeScript (`files/domain/image-clean.ts`), no image library: pixels are not decoded, so resizing, thumbnails and format conversion are a follow-up that needs an image library (an owner-reviewed dependency).
     - `-master.volumeSizeLimitMB=256` (amended 2026-11-29, session 28). With `-volume.max=0` the volume count follows the free disk divided by the volume size, and each bucket reserves 7 volumes. With 1 GB volumes the CI runner had room only for the first bucket, so writes to the second failed with S3 `InternalError` (500). Reproduced with an 8 GB disk; 256 MB volumes fit both buckets. Objects here are at most 10 MiB, so small volumes cost nothing.
2. **One port, one adapter:**
   - `platform/storage/object-storage.ts` (`ObjectStorage`): put, get bytes (size-bounded), head, delete, presigned PUT and GET, public URL, list for cleanup, health.
   - `S3ObjectStorage` is the only implementation. It uses `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1178.0 with path-style addressing, so any S3-compatible store works by configuration. No SDK type leaves the platform layer.
   - It uses two clients with the same keys: one for `STORAGE_ENDPOINT` (inside the deployment), one that only **signs** URLs for `STORAGE_PUBLIC_URL`. A signature is valid only for the host it was signed for, so the proxy keeps the `Host` header (Caddy's default). Tested through HTTPS Caddy: upload and download succeed; unsigned and tampered URLs get 403.
   - Checksums are sent only "when required". The SDK's newer defaults add checksum parameters to presigned URLs, and SeaweedFS answered 400.
3. **Buckets:**
   - `wassel-public`: anonymous GET of single objects only; no listing, no writing.
   - `wassel-private`: no anonymous access.
   - CORS allows browser uploads from the console origins (`CORS_ORIGINS`) only.
   - All of this is applied by the idempotent `storage-setup` command (`pnpm --filter @dp/api storage:setup`, or the `storage-setup` service on a server). On a server it has its own login; the application's login can only read, write and list the two buckets (amended 2026-12-26, T-SEC-004).
4. **Upload in three steps** (module `files`, table `stored_files`):
   1. `POST /files/uploads` records a PENDING file and returns a presigned PUT for `pending/<id>` in the private bucket. The exact size is signed, so the store refuses any other size, and the URL lives 10 minutes.
   2. The client PUTs the bytes directly to the store.
   3. `POST /files/:id/complete` (uploader only):
      - reads the object back and checks the size and the **real type from the file's signature** (PNG, JPEG, WebP, PDF; never SVG);
      - writes it once under its final key (`<folder>/<id>.<ext>`, server-generated only) in the public or private bucket;
      - records its SHA-256 and marks it READY.

      A refused file is REJECTED and its bytes removed.
5. **Purposes:**

   | Purpose | Visibility | Types and size | Who uploads | Who reads |
   |---|---|---|---|---|
   | `BRANDING_ASSET` | Public | PNG, JPEG or WebP, up to 2 MiB | New permission `branding.manage` (SUPER_ADMIN) | Anyone, through the public URL |
   | `STORE_LOGO` (T-MERCHANT-008) | Public | PNG, JPEG or WebP, up to 2 MiB and 2048 px a side | `merchant.portal`; set on a branch with `store.settings` | Anyone, through the public URL |
   | `STORE_COVER` (T-MERCHANT-008) | Public | PNG, JPEG or WebP, up to 5 MiB and 4096 px a side | As the logo | Anyone, through the public URL |
   | `COURIER_DOCUMENT` | Private | PNG, JPEG or PDF, up to 10 MiB | The courier (`courier.work`), who owns it | The owner, or Operations (`couriers.manage`). Staff reads are audited (`file.viewed`, D-023). Others get 404 |
   | `MERCHANT_DOCUMENT` (session 33) | Private | PNG, JPEG or PDF, up to 10 MiB | The merchant OWNER or `merchants.manage` | Only through the merchant document routes; the uploader has no right of their own |

6. **Reading:** a public file has a permanent URL; a private file gets a presigned GET that lives 5 minutes.
7. **Deleting:** by the owner (branding: `branding.manage`) sets DELETED and writes `files.file_deleted` in the same transaction; the worker removes the bytes and retries until the store accepts it (amended 2026-12-23, T-MERCHANT-008). The row stays.
8. **Database guards:**
   - CHECKs per status;
   - a trigger keeps a file's facts (key, type, size, owner, purpose) and final states fixed;
   - the runtime role cannot DELETE.
9. **Cleanup:** the worker job, every 15 minutes:
   - expires PENDING rows past their window;
   - deletes **every** object under `pending/` older than an hour, recorded or not, because a presigned URL can be reused within its lifetime.
10. **Deployment:**
    - SeaweedFS joins `compose.data.yaml` (private in topology A; published on the private address in B);
    - Caddy serves it at `files.<domain>` (20 MB body limit; the signed size is the real limit);
    - storage settings are optional: without `STORAGE_ENDPOINT` the file routes answer `503 STORAGE_NOT_CONFIGURED` (a new `UNAVAILABLE` error kind);
    - outside development, the public URL must be HTTPS;
    - `GET /admin/system/storage` (`audit.read`) reports reachability without keys or addresses.

## Consequences

- Product images (T-CATALOG-003), branding logos (T-BRAND-001), incident evidence and support attachments can reuse this flow by adding a purpose and its access rule.
- **Not done yet:**
  - **Image re-encoding,** which would also strip EXIF location data from photos. Its slot is the single write in `complete`. It is needed before customer or courier photos are shown publicly.
  - **Malware scanning** (PDFs).
  - **Quotas, lifecycle rules in the store, and backups of the storage volume** (T-OPS-004).
- **Moving storage elsewhere:** a different S3 store, a dedicated server, or topology C needs configuration only.
