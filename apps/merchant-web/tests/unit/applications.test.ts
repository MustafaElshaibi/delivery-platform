import { describe, expect, it } from 'vitest';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { documentsStillNeeded } from '../../src/lib/applications';

describe('store applications (T-MERCHANT-009)', () => {
  it('asks only for documents that are missing or were refused', () => {
    const documents = ['MISSING', 'SUBMITTED', 'ACCEPTED', 'REJECTED'].map((status) => ({
      status,
    }));
    expect(documentsStillNeeded(documents).map((d) => d.status)).toEqual(['MISSING', 'REJECTED']);
  });

  it('names every application state in both languages', () => {
    for (const state of ['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CLOSED']) {
      expect(en.application.state[state]).toBeTruthy();
      expect(ar.application.state[state]).toBeTruthy();
    }
  });
});
