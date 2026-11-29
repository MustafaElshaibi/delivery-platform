import { appName, WASSEL_BRANDING } from '@dp/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import type { CSSProperties, ReactNode } from 'react';
import { I18nProvider, useT } from '../i18n/i18n';
import { currentLocale, directionOf } from '../i18n/locale';
import { APP, useBranding } from '../lib/branding';
import { getBranding } from '../server/branding.functions';
import appCss from '../styles.css?url';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // The language cookie is read on the server for the first render and in the browser after it,
  // so the page is rendered once in the right language and direction (T-WEB-012).
  beforeLoad: () => ({ locale: currentLocale() }),
  // Platform identity (T-BRAND-002): cached by the server, so a minute of staleness is fine.
  loader: () => getBranding(),
  staleTime: 60_000,
  head: ({ match, loaderData }) => {
    const branding = loaderData ?? WASSEL_BRANDING;
    const favicon = branding.assets.favicon;
    return {
      meta: [
        { charSet: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'robots', content: 'noindex, nofollow' },
        { name: 'theme-color', content: branding.colors.primary },
        { title: appName(branding, APP, match.context.locale) },
      ],
      links: [
        { rel: 'stylesheet', href: appCss },
        ...(favicon ? [{ rel: 'icon', href: favicon }] : []),
      ],
    };
  },
  notFoundComponent: NotFound,
  component: () => (
    <RootDocument>
      <Outlet />
    </RootDocument>
  ),
});

function NotFound() {
  const t = useT();
  return (
    <main className="mx-auto mt-24 max-w-sm px-4 text-center">
      <h1 className="text-xl font-semibold">{t.common.pageNotFound}</h1>
    </main>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  const { locale } = Route.useRouteContext();
  const { colors } = useBranding();
  // Brand colours as CSS variables; Tailwind's `brand-*` colours read them (styles.css).
  const brandVars = {
    '--brand-primary': colors.primary,
    '--brand-secondary': colors.secondary,
    '--brand-accent': colors.accent,
  } as CSSProperties;
  return (
    <html lang={locale} dir={directionOf(locale)} style={brandVars}>
      <head>
        <HeadContent />
      </head>
      <body>
        <I18nProvider locale={locale}>{children}</I18nProvider>
        <Scripts />
      </body>
    </html>
  );
}
