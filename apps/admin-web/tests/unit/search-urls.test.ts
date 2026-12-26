import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const server = join(import.meta.dirname, '../../src/server');

/** A GET server function sends its input in the URL; a search may be a name or a phone number. */
describe('staff search text', () => {
  const functions = readdirSync(server)
    .filter((file) => file.endsWith('.functions.ts'))
    .flatMap((file) =>
      readFileSync(join(server, file), 'utf8')
        .split(/(?=export const )/)
        .filter((part) => part.includes('createServerFn('))
        .map((part) => ({
          name: `${file}: ${/export const (\w+)/.exec(part)?.[1]}`,
          get: part.includes("method: 'GET'"),
          search: /\bq(: z\.|,)/.test(part.slice(0, part.indexOf('.handler('))),
        })),
    );

  it('finds the search functions', () => {
    expect(functions.filter((f) => f.search).length).toBeGreaterThanOrEqual(5);
  });

  it('never goes into a URL (ASVS 14.2.1)', () => {
    expect(functions.filter((f) => f.search && f.get).map((f) => f.name)).toEqual([]);
  });
});
