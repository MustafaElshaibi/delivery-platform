import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrescriptionField } from '../../src/components/prescription-field';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';

const render = (messages: typeof en, saved: boolean) =>
  renderToStaticMarkup(
    createElement(PrescriptionField, {
      saved,
      checked: false,
      texts: {
        label: messages.catalog.needsPrescription,
        hint: messages.catalog.prescriptionHint,
        locked: messages.catalog.prescriptionLocked,
      },
      onChange: () => {},
    }),
  );

describe('prescription mark (D-069)', () => {
  it('can be turned on, and explains what it does', () => {
    const html = render(en, false);
    expect(html).toContain('Needs a prescription');
    expect(html).toContain('cannot be ordered in the app');
    expect(html).not.toContain('disabled');
    expect(html).not.toContain('checked');
  });

  it('is fixed once saved, and points to support', () => {
    for (const messages of [en, ar]) {
      const html = render(messages, true);
      expect(html).toContain('disabled=""');
      expect(html).toContain('checked=""');
      expect(html).toContain(messages.catalog.prescriptionLocked);
    }
    expect(en.catalog.prescriptionLocked).toBe('Ask support to change it.');
    expect(en.errors.PRESCRIPTION_CLEAR_STAFF_ONLY).toBeTruthy();
    expect(ar.errors.PRESCRIPTION_CLEAR_STAFF_ONLY).toBeTruthy();
  });
});
