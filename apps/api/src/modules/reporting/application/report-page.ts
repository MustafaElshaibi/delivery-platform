import {
  type DocumentColumn,
  type DocumentContent,
  type DocumentFact,
  type DocumentLanguage,
  type DocumentRow,
  type DocumentTable,
  keepOrder,
  rightToLeft,
  type ReportName,
  type ValueKind,
} from '../../../platform/documents/index.js';
import { optionalColumn, REPORT_CATALOGUE } from '../domain/report-catalogue.js';

const WORDS = {
  market: { ar: 'السوق', en: 'Market' },
  currency: { ar: 'العملة', en: 'Currency' },
  period: { ar: 'الفترة (أيام بالتوقيت العالمي)', en: 'Period (UTC days)' },
  asOf: { ar: 'حتى نهاية يوم (بالتوقيت العالمي)', en: 'As of the end of (UTC day)' },
  to: { ar: 'إلى', en: 'to' },
} as const;

/** The parts every report shares: which market and period it covers, and how lines are written. */
export class ReportPage {
  constructor(
    readonly report: ReportName,
    readonly language: DocumentLanguage,
    private readonly scope: { market: string; currency: string },
  ) {}

  document(
    facts: DocumentFact[],
    tables: DocumentTable[],
    warnings: string[] = [],
  ): DocumentContent {
    return {
      language: this.language,
      title: REPORT_CATALOGUE[this.report].title[this.language],
      note: null,
      facts: [
        this.fact(WORDS.market[this.language], this.scope.market),
        this.fact(WORDS.currency[this.language], this.scope.currency),
        ...facts,
      ],
      warnings,
      tables,
    };
  }

  fact(label: string, value: string, kind: ValueKind = 'text'): DocumentFact {
    return { label, value, kind };
  }

  /** A date or a code that keeps its own order inside a sentence. */
  ordered(text: string): string {
    return keepOrder(text);
  }

  /** The days a period report covers, both included. */
  period({ from, to }: { from: Date; to: Date }): DocumentFact {
    const day = (d: Date) => keepOrder(d.toISOString().slice(0, 10));
    return this.between(WORDS.period[this.language], day(from), day(to));
  }

  /** From one moment to another, the earlier one read first in either language. */
  between(label: string, start: string, end: string): DocumentFact {
    const { language } = this;
    const text = `${start} ${WORDS.to[language]} ${end}`;
    return this.fact(label, language === 'ar' ? rightToLeft(text) : text);
  }

  asOf(at: Date): DocumentFact {
    return this.fact(WORDS.asOf[this.language], at.toISOString().slice(0, 10), 'day');
  }

  optional(key: string, kind: ValueKind): DocumentColumn {
    return { ...optionalColumn(this.report, key, this.language), kind };
  }

  line(cells: (string | null)[], role: DocumentRow['role'] = 'line'): DocumentRow {
    return { role, cells };
  }
}
