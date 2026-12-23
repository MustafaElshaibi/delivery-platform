import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrescriptionList } from '../../src/components/prescription-list';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';

const render = (messages: typeof en, reason: string, products = 1) =>
  renderToStaticMarkup(
    createElement(PrescriptionList, {
      products: products ? [{ id: 'p1', name: 'Amoxicillin', nameAr: 'أموكسيسيلين' }] : [],
      reason,
      busy: false,
      texts: {
        none: messages.prescription.none,
        reason: messages.prescription.reason,
        clear: messages.prescription.clear,
      },
      onReason: () => {},
      onClear: () => {},
    }),
  );

describe('clearing a prescription mark (D-069)', () => {
  it('names each product and needs a reason first, in both languages', () => {
    for (const messages of [en, ar]) {
      const without = render(messages, '  ');
      expect(without).toContain('Amoxicillin');
      expect(without).toContain(messages.prescription.reason);
      expect(without).toContain('disabled=""');
      expect(render(messages, 'marked by mistake')).not.toContain('disabled=""');
      expect(render(messages, '', 0)).toContain(messages.prescription.none);
    }
  });
});
