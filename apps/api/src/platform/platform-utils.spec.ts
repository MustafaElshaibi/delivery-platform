import type { ValidationError } from '@nestjs/common';
import { flattenValidationErrors } from './http/validation.js';
import { outboxBackoffMs } from './messaging/outbox-relay.service.js';
import { redisOptionsFromUrl } from './redis/redis-options.js';

describe('flattenValidationErrors', () => {
  it('produces dotted/indexed field paths for nested errors', () => {
    const errors = [
      {
        property: 'items',
        children: [
          {
            property: '0',
            children: [{ property: 'quantity', constraints: { min: 'quantity must be >= 1' } }],
          },
        ],
      },
      { property: 'note', constraints: { maxLength: 'too long' } },
    ] as unknown as ValidationError[];
    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'items[0].quantity', issue: 'quantity must be >= 1' },
      { field: 'note', issue: 'too long' },
    ]);
  });
});

describe('outboxBackoffMs', () => {
  it('grows exponentially and is capped at 5 minutes', () => {
    expect(outboxBackoffMs(1)).toBe(1000);
    expect(outboxBackoffMs(2)).toBe(2000);
    expect(outboxBackoffMs(4)).toBe(8000);
    expect(outboxBackoffMs(50)).toBe(300_000);
  });
});

describe('redisOptionsFromUrl', () => {
  it('parses credentials, db index and TLS', () => {
    expect(redisOptionsFromUrl('redis://:p%40ss@cache:6380/2')).toMatchObject({
      host: 'cache',
      port: 6380,
      password: 'p@ss',
      db: 2,
      tls: undefined,
    });
    expect(redisOptionsFromUrl('rediss://user:pw@host').tls).toEqual({});
    expect(redisOptionsFromUrl('redis://host').db).toBe(0);
  });

  it('rejects an invalid database index', () => {
    expect(() => redisOptionsFromUrl('redis://host/abc')).toThrow();
  });
});
