import { DomainError } from '../../../common/errors/domain-error.js';
import type { DocumentFormat } from '../../../platform/documents/index.js';

/** A preview shows the first lines; a file holds every line or is refused, never cut short. */
const PREVIEW_LINES = 200;
/** What each kind of file can hold and still open quickly on an ordinary computer. */
export const FILE_LINES: Record<DocumentFormat, number> = {
  xlsx: 50_000,
  pdf: 10_000,
  docx: 5_000,
};
const BATCH = 500;

export class LineBudget {
  private constructor(
    private left: number,
    private readonly limit: number | null,
  ) {}

  static preview = () => new LineBudget(PREVIEW_LINES, null);
  static file = (format: DocumentFormat) => new LineBudget(FILE_LINES[format], FILE_LINES[format]);

  /** Lines already in hand. */
  take<T>(rows: readonly T[]): { rows: T[]; more: boolean } {
    const kept = rows.slice(0, this.left);
    const more = rows.length > kept.length;
    if (more) this.refuse();
    this.left -= kept.length;
    return { rows: kept, more };
  }

  /** Lines read page by page, no further than the budget allows. */
  async gather<T>(
    page: (
      cursor: string | undefined,
      take: number,
    ) => Promise<{
      items: readonly T[];
      nextCursor: string | null;
    }>,
  ): Promise<{ rows: T[]; more: boolean }> {
    const rows: T[] = [];
    let cursor: string | undefined;
    while (this.left > 0) {
      const found = await page(cursor, Math.min(BATCH, this.left));
      rows.push(...found.items);
      this.left -= found.items.length;
      if (!found.nextCursor) return { rows, more: false };
      cursor = found.nextCursor;
    }
    this.refuse();
    return { rows, more: true };
  }

  private refuse() {
    if (this.limit === null) return;
    throw new DomainError(
      'RULE_VIOLATION',
      'REPORT_TOO_LONG',
      `This file can hold ${this.limit} lines. Choose a shorter period or another file type.`,
      [{ field: 'format', issue: `at most ${this.limit} lines` }],
    );
  }
}
