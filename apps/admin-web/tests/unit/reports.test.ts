import { describe, expect, it } from 'vitest';
import { reportFileHref, reportQuestion, reportValue } from '../../src/lib/reports';
import { toForm, toggled, toValue } from '../../src/lib/report-design';

const MARKET = '01900000-0000-7000-8000-000000000001';

describe('reports as files (T-SETTLEMENT-010)', () => {
  it('shows a figure exactly, grouped, never through a number', () => {
    expect(reportValue('-9007199254740993.50', 'money')).toBe('-9,007,199,254,740,993.50');
    expect(reportValue('2026-12-26T20:19:55.000Z', 'instant')).toBe('2026-12-26 20:19');
    expect(reportValue('Total', 'instant')).toBe('Total');
    expect(reportValue('1234', 'code')).toBe('1234');
    expect(reportValue(null, 'money')).toBe('');
  });

  it('links to a file with only what was asked', () => {
    const question = {
      report: 'payouts' as const,
      marketId: MARKET,
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    };
    const href = new URL(
      reportFileHref(question, { format: 'pdf', language: 'ar', inline: false }),
      'http://x',
    );
    expect(href.pathname).toBe('/api/reports/file');
    expect(Object.fromEntries(href.searchParams)).toEqual({
      ...question,
      format: 'pdf',
      language: 'ar',
    });
    expect(reportFileHref(question, { format: 'pdf', language: 'ar', inline: true })).toContain(
      'inline=true',
    );
  });

  it('asks Insights for the last days or for dates, as the page does', () => {
    const href = new URL(
      reportFileHref(
        { report: 'insights-sales', marketId: MARKET, days: 7 },
        { format: 'xlsx', language: 'en', inline: false },
      ),
      'http://x',
    );
    const { format, language, ...asked } = Object.fromEntries(href.searchParams);
    expect([format, language]).toEqual(['xlsx', 'en']);
    expect(reportQuestion.parse(asked)).toEqual({
      report: 'insights-sales',
      marketId: MARKET,
      days: 7,
    });
  });

  it('passes on no report it does not know, and no made-up parameter', () => {
    expect(reportQuestion.safeParse({ report: 'users', marketId: MARKET }).success).toBe(false);
    expect(reportQuestion.parse({ report: 'in-flight', marketId: MARKET, code: 'x' })).toEqual({
      report: 'in-flight',
      marketId: MARKET,
    });
    // As it comes back from the address of the page.
    expect(
      reportQuestion.parse({
        report: 'payables',
        marketId: MARKET,
        asOf: '2026-12-31T23:59:59.999Z',
        includeZero: 'false',
      }),
    ).toMatchObject({ includeZero: false });
  });
});

describe('the design form', () => {
  const saved = {
    logoSource: 'BRAND',
    logoFileId: null,
    logoPosition: 'START',
    companyNameAr: null,
    companyNameEn: 'Company',
    addressAr: null,
    addressEn: null,
    taxNumber: null,
    registrationNumber: null,
    phone: null,
    email: null,
    website: null,
    headerTextAr: null,
    headerTextEn: null,
    footerTextAr: null,
    footerTextEn: null,
    accentColor: '#D13B00',
    paper: 'A4',
    orientation: 'AUTO',
    textSize: 'NORMAL',
    pageNumbers: true,
    printedLine: true,
    signaturesAr: ['المحاسب'],
    signaturesEn: ['Accountant', 'Manager'],
    reports: { payouts: { titleEn: 'Paid' } },
  };

  it('gives back what was saved when nothing was changed', () => {
    expect(toValue(toForm(saved))).toEqual(saved);
  });

  it('saves an emptied text as none, never as an empty line on the paper', () => {
    const form = toForm(saved);
    const value = toValue({
      ...form,
      companyNameEn: '   ',
      reports: { payouts: { titleEn: '' }, movements: { signatures: false } },
    });
    expect(value.companyNameEn).toBeNull();
    expect(value.reports).toEqual({ movements: { signatures: false } });
  });

  it('leaves a column out, and brings it back', () => {
    expect(toggled(['code'], 'source', false)).toEqual(['code', 'source']);
    expect(toggled(['code', 'source'], 'code', true)).toEqual(['source']);
  });
});
