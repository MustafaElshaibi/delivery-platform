import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { DomainError } from '../../common/errors/domain-error.js';

/** The most rows one page of a capped list holds, and what a request without `limit` gets. */
export const CAPPED_PAGE_SIZE = 200;

/**
 * A page of a list whose `data` stays a plain array: the envelope puts `nextCursor` in `meta`
 * (ADR-0004 §9), so a client that ignores paging keeps working.
 */
export class Paged<T> {
  constructor(
    readonly items: T[],
    readonly nextCursor: string | null,
  ) {}
}

/** Takes `limit + 1` rows: the extra one only says that another page exists. */
export function pageOfRows<R extends { id: string }, T>(
  rows: R[],
  limit: number,
  view: (row: R) => T,
): Paged<T> {
  const page = rows.slice(0, limit);
  return new Paged(page.map(view), rows.length > limit ? page[page.length - 1]!.id : null);
}

export function unknownCursor(): DomainError {
  return new DomainError('INVALID_INPUT', 'INVALID_CURSOR', 'The page cursor is not valid.', [
    { field: 'cursor', issue: 'unknown' },
  ]);
}

export class CappedPageQuery {
  @ApiPropertyOptional({ format: 'uuid', description: '`meta.nextCursor` of the previous page' })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: CAPPED_PAGE_SIZE, default: CAPPED_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CAPPED_PAGE_SIZE)
  limit?: number;
}
