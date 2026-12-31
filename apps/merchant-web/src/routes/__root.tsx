import { appName, WASSEL_BRANDING } from '@dp/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import type { CSSProperties, ReactNode } from 'react';
import { Toaster } from '../components/toaster';
import { I18nProvider, useT } from '../i18n/i18n';
import { currentLocale, directionOf } from '../i18n/locale';
import { APP, useBranding } from '../lib/branding';
import { getBranding } from '../server/branding.functions';
import { ownColours } from '../lib/brand-colours';
import bagIcon from '@dp/design-system/icon.svg?url';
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
    const favicon = branding.assets.favicon ?? bagIcon;
    return {
      meta: [
        { charSet: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'robots', content: 'noindex, nofollow' },
        {
          name: 'theme-color',
          // The brand orange of the design system (flame 600) unless the dashboard has a colour.
          content: ownColours(branding.colors.primary)?.light ?? '#d13b00',
        },
        { title: appName(branding, APP, match.context.locale) },
      ],
      links: [
        { rel: 'stylesheet', href: appCss },
        { rel: 'icon', href: favicon },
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
      <h1 className="ws-title-lg">{t.common.pageNotFound}</h1>
    </main>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  const { locale } = Route.useRouteContext();
  const { colors, defaultTheme } = useBranding();
  // The dashboard's colour, once one was chosen; the design system reads these two (tokens.css).
  const own = ownColours(colors.primary);
  const brandVars = own
    ? ({ '--brand-primary': own.light, '--brand-primary-dark': own.dark } as CSSProperties)
    : undefined;
  return (
    <html lang={locale} dir={directionOf(locale)} data-theme={defaultTheme} style={brandVars}>
      <head>
        <HeadContent />
      </head>
      <body className="ws">
        <I18nProvider locale={locale}>
          {children}
          <Toaster />
        </I18nProvider>
        <Scripts />
      </body>
    </html>
  );
}
