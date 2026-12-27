import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { insightsAr } from '../../src/i18n/insights.ar';
import { insightsEn } from '../../src/i18n/insights.en';
import { askOf, insightsSearch } from '../../src/lib/insights';
import { reportFileHref, reportQuestion } from '../../src/lib/reports';

const MARKET = '01900000-0000-7000-8000-000000000001';
const STORE = '01900000-0000-7000-8000-000000000002';

describe('the insights page (T-WEB-020)', () => {
  it('asks for thirty days, a chosen number of days, or two dates, never both', () => {
    expect(askOf({}, MARKET)).toEqual({ marketId: MARKET, days: 30 });
    expect(askOf({ days: 7, storeId: STORE }, MARKET)).toEqual({
      marketId: MARKET,
      storeId: STORE,
      days: 7,
    });
    const dates = { from: '2026-12-01', to: '2026-12-10' };
    expect(askOf({ days: 7, ...dates }, MARKET)).toEqual({ marketId: MARKET, ...dates });
    expect(askOf({ from: dates.from }, MARKET)).toEqual({ marketId: MARKET, days: 30 });
  });

  it('drops what a hand-edited address gets wrong and keeps the rest', () => {
    expect(insightsSearch.parse({ marketId: MARKET, days: 12, from: 'x', cityId: 'aden' })).toEqual(
      { marketId: MARKET },
    );
  });

  it('the file of the report covers what the page shows', () => {
    const question = { report: 'insights' as const, ...askOf({ days: 7 }, MARKET) };
    const href = reportFileHref(question, { format: 'xlsx', language: 'ar' });
    const params = Object.fromEntries(new URL(href, 'http://x').searchParams);
    expect(params).toEqual({
      report: 'insights',
      marketId: MARKET,
      days: '7',
      format: 'xlsx',
      language: 'ar',
    });
    expect(reportQuestion.parse(params)).toEqual(question);
  });

  it('says every reason as the printed report does', () => {
    const words = readFileSync(
      resolve(__dirname, '../../../api/src/modules/insights/domain/insights-words.ts'),
      'utf8',
    );
    const list = words.slice(words.indexOf('const REASONS'), words.indexOf('/** A new code'));
    const printed = [...list.matchAll(/([A-Z_]+): w\(\s*'([^']+)',\s*'([^']+)'/g)];
    expect(printed.length).toBeGreaterThan(20);
    expect(insightsAr.reasons).toEqual(Object.fromEntries(printed.map((m) => [m[1], m[2]])));
    expect(insightsEn.reasons).toEqual(Object.fromEntries(printed.map((m) => [m[1], m[3]])));
  });
});
