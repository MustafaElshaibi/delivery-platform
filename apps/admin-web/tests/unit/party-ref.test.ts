import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PartyRef } from '../../src/components/party-ref';
import { I18nProvider } from '../../src/i18n/i18n';

const ID = '01a28e22-4807-76c7-b6fa-3d4de3978187';
const render = (name: string | null | undefined) =>
  renderToStaticMarkup(
    createElement(I18nProvider, {
      locale: 'en',
      children: createElement(PartyRef, { id: ID, name }),
    }),
  );

describe('PartyRef', () => {
  it('shows the name with the short id and a copy button', () => {
    const html = render('Crater Market');
    expect(html).toContain('Crater Market');
    expect(html).toContain('data-testid="party-name"');
    expect(html).toContain('01a28e22');
    expect(html).toContain('>Copy<');
  });

  it('shows the id alone when the name is unknown', () => {
    for (const name of [null, undefined, '']) {
      const html = render(name);
      expect(html).not.toContain('party-name');
      expect(html).toContain('01a28e22');
      expect(html).toContain('>Copy<');
    }
  });
});
