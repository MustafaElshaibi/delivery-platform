import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProductList, type ProductRow } from '../../src/components/product-list';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';

const product = (patch: Partial<ProductRow>): ProductRow => ({
  id: 'p1',
  name: 'Amoxicillin',
  nameAr: 'أموكسيسيلين',
  description: 'Capsules',
  categoryName: 'Cabinet',
  categoryNameAr: 'خزانة',
  isActive: true,
  requiresPrescription: false,
  imageFileId: null,
  imageUrl: null,
  ...patch,
});

const render = (messages: typeof en, locale: string, row: ProductRow) =>
  renderToStaticMarkup(
    createElement(ProductList, {
      products: [row],
      locale,
      busy: false,
      texts: messages.products,
      onChange: () => Promise.resolve(true),
    }),
  );

describe('staff product review (D-069)', () => {
  it('offers Mark on an unmarked product and Clear with a badge on a marked one', () => {
    for (const [messages, locale] of [
      [en, 'en'],
      [ar, 'ar'],
    ] as const) {
      const plain = render(messages, locale, product({}));
      expect(plain).toContain(`aria-label="${messages.products.mark}: Amoxicillin"`);
      expect(plain).not.toContain(messages.products.marked);
      expect(plain).toContain(messages.products.noPicture);

      const marked = render(
        messages,
        locale,
        product({ requiresPrescription: true, isActive: false, imageUrl: 'https://cdn/x.jpg' }),
      );
      expect(marked).toContain(`aria-label="${messages.products.clear}: Amoxicillin"`);
      expect(marked).toContain(messages.products.marked);
      expect(marked).toContain(messages.products.inactive);
      expect(marked).toContain('src="https://cdn/x.jpg"');
    }
  });

  it('shows the category in the reader’s language', () => {
    expect(render(ar, 'ar', product({}))).toContain('خزانة');
    expect(render(en, 'en', product({}))).toContain('Cabinet');
  });
});
