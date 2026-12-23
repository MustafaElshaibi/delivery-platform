import { DomainError } from '../../common/errors/domain-error.js';
import { escapeLike, type SearchTerms, searchTerms } from '../../common/search/search-terms.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService, TransactionClient } from './prisma.service.js';

/** The longest one search statement may run before PostgreSQL cancels it. */
export const SEARCH_STATEMENT_TIMEOUT_MS = 2_000;

/** The typed text as the database spells it (`search_normalize`), checked and split. */
export async function readSearchTerms(prisma: PrismaService, q: string): Promise<SearchTerms> {
  const [row] = await prisma.$queryRaw<{ text: string }[]>`SELECT search_normalize(${q}) AS text`;
  return searchTerms(row!.text);
}

/**
 * The row's stored `search_normalize`d names (`search_text`) contain every word. `column` is
 * written by the caller and never comes from a request.
 */
export function containsEveryWord(column: Prisma.Sql, words: readonly string[]): Prisma.Sql {
  return Prisma.join(
    words.map((w) => Prisma.sql`${column} LIKE ${`%${escapeLike(w)}%`}`),
    ' AND ',
  );
}

/**
 * Runs the reads in a transaction whose statements are cancelled after `ms`
 * (503 SEARCH_TIMEOUT).
 */
export async function withStatementTimeout<T>(
  prisma: PrismaService,
  run: (db: TransactionClient) => Promise<T>,
  ms = SEARCH_STATEMENT_TIMEOUT_MS,
): Promise<T> {
  try {
    return await prisma.$transaction(async (db) => {
      await db.$queryRaw`SELECT set_config('statement_timeout', ${String(ms)}, true)`;
      return run(db);
    });
  } catch (error) {
    if (!isStatementTimeout(error)) throw error;
    throw new DomainError(
      'UNAVAILABLE',
      'SEARCH_TIMEOUT',
      'The search took too long. Try a longer or different word.',
    );
  }
}

function isStatementTimeout(error: unknown): boolean {
  return error instanceof Error && /57014|statement timeout/.test(error.message);
}
