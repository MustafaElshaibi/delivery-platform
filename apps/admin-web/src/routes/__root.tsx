import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { I18nProvider, messagesFor, useT } from '../i18n/i18n';
import { currentLocale, directionOf } from '../i18n/locale';
import appCss from '../styles.css?url';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // The language cookie is read on the server for the first render and in the browser after it,
  // so the page is rendered once in the right language and direction (T-WEB-010).
  beforeLoad: () => ({ locale: currentLocale() }),
  head: ({ match }) => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'robots', content: 'noindex, nofollow' },
      { title: messagesFor(match.context.locale).common.appName },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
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
  return (
    <html lang={locale} dir={directionOf(locale)}>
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
