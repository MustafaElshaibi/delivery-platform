import type { ReactNode } from 'react';
import { LanguageSwitch, useT } from '../i18n/i18n';
import { Bag, BrandMark } from './brand-mark';

/** Pages before signing in: the brand on one side, one form on the other. */
export function AuthPage({
  title,
  footer,
  children,
}: {
  title: string;
  /** Links to the neighbouring pages. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-2 lg:grid-rows-1">
      <div className="relative overflow-hidden bg-primary px-5 py-5 text-on-primary lg:flex lg:flex-col lg:justify-between lg:p-12">
        <BrandMark size="lg" />
        <p className="ws-display relative z-10 mt-6 hidden max-w-md lg:block">{t.login.promise}</p>
        <Bag className="absolute -end-10 -bottom-28 size-64 opacity-15 lg:-end-24 lg:-bottom-24 lg:size-[34rem]" />
      </div>
      <main className="mx-auto w-full max-w-md px-5 py-8 lg:self-center">
        <div className="mb-6 flex items-center justify-between gap-3">
          <h1 className="ws-title-lg">{title}</h1>
          <LanguageSwitch />
        </div>
        {children}
        {footer && <div className="mt-6 grid justify-items-center gap-1">{footer}</div>}
      </main>
    </div>
  );
}
