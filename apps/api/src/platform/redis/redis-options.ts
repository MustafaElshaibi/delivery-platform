import type { RedisOptions } from 'ioredis';
import './bullmq-shutdown.js';

/**
 * Converts a redis:// or rediss:// URL into ioredis options. Used for BullMQ, which accepts
 * options rather than a URL, so every Redis connection shares one parsing rule.
 */
export function redisOptionsFromUrl(url: string): RedisOptions {
  const parsed = new URL(url);
  const db = parsed.pathname.length > 1 ? Number(parsed.pathname.slice(1)) : 0;
  if (!Number.isInteger(db) || db < 0) {
    throw new Error('REDIS_URL database index must be a non-negative integer');
  }
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db,
    tls: parsed.protocol === 'rediss:' ? {} : undefined,
  };
}
