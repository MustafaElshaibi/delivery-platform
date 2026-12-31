import tokens from '@dp/design-system/tokens.json';
import courierIconPng from '@dp/design-system/brand/app-icon-courier.png?no-inline';
import courierIcon from '@dp/design-system/brand/app-icon-courier.svg?no-inline';
import customerIconPng from '@dp/design-system/brand/app-icon-customer.png?no-inline';
import customerIcon from '@dp/design-system/brand/app-icon-customer.svg?no-inline';
import tabIconPng from '@dp/design-system/brand/favicon.png?no-inline';
import tabIcon from '@dp/design-system/brand/favicon.svg?no-inline';
import arDarkPng from '@dp/design-system/brand/logo-ar-dark.png?no-inline';
import arDark from '@dp/design-system/brand/logo-ar-dark.svg?no-inline';
import arLightPng from '@dp/design-system/brand/logo-ar-light.png?no-inline';
import arLight from '@dp/design-system/brand/logo-ar-light.svg?no-inline';
import enDarkPng from '@dp/design-system/brand/logo-en-dark.png?no-inline';
import enDark from '@dp/design-system/brand/logo-en-dark.svg?no-inline';
import enLightPng from '@dp/design-system/brand/logo-en-light.png?no-inline';
import enLight from '@dp/design-system/brand/logo-en-light.svg?no-inline';
import type { CSSProperties } from 'react';
import { useT } from '../i18n/i18n';
import { Card } from './ui';

/** Wassel's own pictures: what the apps and portals show until the owner uploads others. */
export const WASSEL_LOGOS = {
  ar: { logoLightFileId: arLight, logoDarkFileId: arDark, faviconFileId: tabIcon },
  en: { logoLightFileId: enLight, logoDarkFileId: enDark, faviconFileId: tabIcon },
} as const;

const DARK: CSSProperties = { background: 'var(--ws-clay-900)' };
const LIGHT: CSSProperties = { background: 'var(--ws-clay-0)' };

const FILES = [
  { name: 'logoAr', file: 'wassel-logo-ar', svg: arLight, png: arLightPng, ground: LIGHT },
  { name: 'logoArDark', file: 'wassel-logo-ar-white', svg: arDark, png: arDarkPng, ground: DARK },
  { name: 'logoEn', file: 'wassel-logo-en', svg: enLight, png: enLightPng, ground: LIGHT },
  { name: 'logoEnDark', file: 'wassel-logo-en-white', svg: enDark, png: enDarkPng, ground: DARK },
  { name: 'customerIcon', file: 'wassel-app-icon', svg: customerIcon, png: customerIconPng },
  { name: 'courierIcon', file: 'wassel-courier-icon', svg: courierIcon, png: courierIconPng },
  { name: 'tabIcon', file: 'wassel-tab-icon', svg: tabIcon, png: tabIconPng },
] as const;

const { flame, plum, honey, clay } = tokens.color;
const PALETTE = [
  { name: 'header', hex: flame[500] },
  { name: 'primary', hex: flame[600] },
  { name: 'deep', hex: plum[900] },
  { name: 'accent', hex: honey[400] },
  { name: 'cream', hex: clay[100] },
  { name: 'ink', hex: clay[900] },
] as const;

/** The logos, icons and colours of the platform, to look at and to download. */
export function BrandFiles() {
  const t = useT().branding;
  return (
    <Card title={t.files}>
      <p className="mb-4 ws-body-sm ws-muted">{t.filesHint}</p>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="brand-files">
        {FILES.map((f) => (
          <li key={f.name} className="space-y-2 ws-body-sm">
            <div
              className="flex h-28 items-center justify-center rounded-sm border border-border p-4"
              style={'ground' in f ? f.ground : undefined}
            >
              <img
                src={f.svg}
                alt={t.fileNames[f.name]}
                className={'ground' in f ? 'max-h-14 max-w-full' : 'h-20 rounded-md'}
              />
            </div>
            <p className="font-medium">{t.fileNames[f.name]}</p>
            <p className="flex gap-4">
              {(['png', 'svg'] as const).map((type) => (
                <a
                  key={type}
                  className="link"
                  href={f[type]}
                  download={`${f.file}.${type}`}
                  aria-label={`${t.download} ${t.fileNames[f.name]} ${type.toUpperCase()}`}
                >
                  {type.toUpperCase()}
                </a>
              ))}
            </p>
          </li>
        ))}
      </ul>
      <h3 className="mt-6 mb-3 ws-title-sm">{t.palette}</h3>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 ws-body-sm">
        {PALETTE.map((c) => (
          <li key={c.name}>
            <span
              aria-hidden
              className="block h-12 rounded-sm border border-border"
              style={{ background: c.hex }}
            />
            <span className="mt-1 block">{t.paletteNames[c.name]}</span>
            <bdi dir="ltr" className="ws-caption ws-muted">
              {c.hex}
            </bdi>
          </li>
        ))}
      </ul>
    </Card>
  );
}
