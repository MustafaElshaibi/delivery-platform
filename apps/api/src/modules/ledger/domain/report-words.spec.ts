import { REVERSAL_KIND } from '../application/ledger.service.js';
import { POSTING_RULES } from './posting-rules/registry.js';
import { ledgerKindName } from './report-words.js';

describe('report words', () => {
  it('names every kind of posting in both languages, so no report prints a code', () => {
    for (const kind of [REVERSAL_KIND, ...POSTING_RULES.map((rule) => rule.kind)]) {
      expect(ledgerKindName(kind, 'en')).not.toBe(kind);
      expect(ledgerKindName(kind, 'ar')).toMatch(/[\u0600-\u06ff]/);
    }
  });
});
