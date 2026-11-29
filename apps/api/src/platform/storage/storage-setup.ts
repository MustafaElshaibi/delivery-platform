import {
  CreateBucketCommand,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { AppEnv } from '../../config/env.js';

/**
 * Prepares the two buckets (T-STORAGE-001, ADR-0022). Idempotent: safe on every deploy.
 *  - both buckets exist;
 *  - the public bucket allows anonymous GET of single objects only (no listing, no writing);
 *  - the private bucket has no anonymous access at all;
 *  - browsers may upload (presigned PUT) from the console origins only (CORS_ORIGINS). Mobile
 *    apps do not need CORS.
 */
export async function setupStorage(
  env: AppEnv,
  log: (line: string) => void = () => undefined,
): Promise<void> {
  if (!env.STORAGE_ENDPOINT) throw new Error('STORAGE_ENDPOINT is not set');
  const s3 = new S3Client({
    region: env.STORAGE_REGION,
    endpoint: env.STORAGE_ENDPOINT,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY ?? '',
      secretAccessKey: env.STORAGE_SECRET_KEY ?? '',
    },
  });
  try {
    for (const bucket of [env.STORAGE_PUBLIC_BUCKET, env.STORAGE_PRIVATE_BUCKET]) {
      try {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        log(`created bucket ${bucket}`);
      } catch (error) {
        const name = (error as { name?: string }).name;
        if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
        log(`bucket ${bucket} exists`);
      }
    }
    await s3.send(
      new PutBucketPolicyCommand({
        Bucket: env.STORAGE_PUBLIC_BUCKET,
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Sid: 'PublicReadObjects',
              Effect: 'Allow',
              Principal: '*',
              Action: ['s3:GetObject'],
              Resource: [`arn:aws:s3:::${env.STORAGE_PUBLIC_BUCKET}/*`],
            },
          ],
        }),
      }),
    );
    log(`public read (objects only) on ${env.STORAGE_PUBLIC_BUCKET}`);
    if (env.CORS_ORIGINS.length > 0) {
      for (const bucket of [env.STORAGE_PUBLIC_BUCKET, env.STORAGE_PRIVATE_BUCKET]) {
        await s3.send(
          new PutBucketCorsCommand({
            Bucket: bucket,
            CORSConfiguration: {
              CORSRules: [
                {
                  AllowedOrigins: env.CORS_ORIGINS,
                  AllowedMethods: ['PUT', 'GET'],
                  AllowedHeaders: ['content-type', 'content-length'],
                  MaxAgeSeconds: 600,
                },
              ],
            },
          }),
        );
      }
      log(`browser uploads allowed from ${env.CORS_ORIGINS.join(', ')}`);
    }
  } finally {
    s3.destroy();
  }
}
