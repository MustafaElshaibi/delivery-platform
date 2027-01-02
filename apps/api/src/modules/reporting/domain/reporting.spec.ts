import {
  DOCUMENT_FORMATS,
  DOCUMENT_LANGUAGES,
  renderDocument,
  REPORT_NAMES,
} from '../../../platform/documents/index.js';
import { POLICIES } from '../../configuration/configuration.public.js';
import { LineBudget } from '../application/line-budget.js';
import { hiddenColumns, REPORT_CATALOGUE } from './report-catalogue.js';
import { applyReportOptions, designFor } from './report-design.js';
import { sampleContent } from './report-sample.js';

const definition = POLICIES['platform.report_design'];
const settings = (change: object = {}) =>
  definition.schema.parse({ ...definition.defaultValue, ...change });
const brand = { nameAr: 'وصّل', nameEn: 'Wassel', companyLegalName: null };
const printed = { at: new Date('2026-12-26T20:19:00Z'), by: 'Salma' };
const design = (change: object, language: 'ar' | 'en' = 'en') =>
  designFor({
    settings: settings(change),
    brand,
    report: 'general-ledger',
    language,
    logo: null,
    printed,
  });

describe('the design of reports (T-SETTLEMENT-010)', () => {
  it('starts with no company detail: nothing is made up and nothing empty is printed', () => {
    const d = design({});
    expect(d.companyName).toBe('Wassel');
    expect(d.companyLines).toEqual([]);
    expect(d.headerText).toBeNull();
    expect(d.footerText).toBeNull();
    // A wide report lies down by itself.
    expect(d.orientation).toBe('LANDSCAPE');
    expect(d.printedLine).toMatch(/^Printed .*2026-12-26 20:19 UTC.* by Salma$/);
  });

  it('prints the details of its language', () => {
    const own = {
      companyNameAr: 'شركة',
      companyNameEn: 'Company',
      addressAr: 'عدن',
      addressEn: 'Aden',
      taxNumber: '123',
      signaturesAr: ['المحاسب'],
      signaturesEn: ['Accountant'],
    };
    const ar = design(own, 'ar');
    expect(ar.companyName).toBe('شركة');
    expect(ar.companyLines[0]).toBe('عدن');
    expect(ar.companyLines[1]).toContain('الرقم الضريبي');
    expect(ar.signatures).toEqual(['المحاسب']);
    expect(design(own).signatures).toEqual(['Accountant']);
  });

  it('gives a receipt the brand and company, and nothing that is meant for reports', () => {
    const input = {
      settings: settings({
        addressEn: 'Aden',
        headerTextEn: 'Confidential',
        footerTextEn: 'Internal use only',
        signaturesEn: ['Accountant'],
        orientation: 'LANDSCAPE',
      }),
      brand,
      language: 'en' as const,
      logo: null,
      printed: { ...printed, by: null },
    };
    expect(designFor({ ...input, report: 'general-ledger' }).headerText).toBe('Confidential');
    expect(designFor({ ...input, report: null })).toMatchObject({
      companyName: 'Wassel',
      companyLines: ['Aden'],
      headerText: null,
      footerText: null,
      signatures: [],
      printedLine: null,
      orientation: 'PORTRAIT',
    });
  });

  it("applies a report's own title, columns and details, and never touches a figure", () => {
    const content = sampleContent('movements', 'en');
    const own = settings({
      reports: { movements: { titleEn: 'Moves', details: false, hiddenColumns: ['transactions'] } },
    });
    const out = applyReportOptions(content, 'movements', own);
    expect(out.title).toBe('Moves');
    expect(out.tables[0]!.rows.some((r) => r.role === 'detail')).toBe(false);
    expect(out.tables[0]!.columns.map((c) => c.key)).toEqual([
      'item',
      'debit',
      'credit',
      'balance',
    ]);
    expect(out.tables[0]!.rows.at(-1)!.cells).toEqual([
      'Total',
      ...content.tables[0]!.rows.at(-1)!.cells.slice(-3),
    ]);
    // Unknown column names are ignored, so an old design never breaks a report.
    expect(hiddenColumns('movements', ['balance'])).toEqual([]);
  });

  it('has an entry for every report, and every file of each one opens', async () => {
    expect(Object.keys(REPORT_CATALOGUE).sort()).toEqual([...REPORT_NAMES].sort());
    for (const report of REPORT_NAMES) {
      for (const language of DOCUMENT_LANGUAGES) {
        const content = applyReportOptions(sampleContent(report, language), report, settings());
        const look = designFor({
          settings: settings(),
          brand,
          report,
          language,
          logo: null,
          printed,
        });
        for (const format of DOCUMENT_FORMATS) {
          const file = await renderDocument(format, content, look, printed.at);
          expect(file.toString('latin1', 0, 4)).toBe(format === 'pdf' ? '%PDF' : 'PK\u0003\u0004');
        }
      }
    }
  });
});

describe('lines of a report', () => {
  const page = (total: number) => (cursor: string | undefined, take: number) => {
    const from = Number(cursor ?? 0);
    const items = Array.from({ length: Math.min(take, total - from) }, (_, i) => from + i);
    const next = from + items.length;
    return Promise.resolve({ items, nextCursor: next < total ? String(next) : null });
  };

  it('a preview stops early and says so', async () => {
    const { rows, more } = await LineBudget.preview().gather(page(1_000));
    expect(rows).toHaveLength(200);
    expect(more).toBe(true);
    expect(LineBudget.preview().take([1, 2])).toEqual({ rows: [1, 2], more: false });
  });

  it('a file holds every line or is refused, never cut short', async () => {
    const whole = await LineBudget.file('docx').gather(page(5_000));
    expect(whole).toMatchObject({ more: false });
    expect(whole.rows).toHaveLength(5_000);
    await expect(LineBudget.file('docx').gather(page(5_001))).rejects.toMatchObject({
      code: 'REPORT_TOO_LONG',
    });
  });
});
