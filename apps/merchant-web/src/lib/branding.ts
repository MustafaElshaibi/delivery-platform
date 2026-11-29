import { appName, type Branding, WASSEL_BRANDING } from '@dp/api-client';
import { getRouteApi } from '@tanstack/react-router';
import { useLocale } from '../i18n/i18n';

const root = getRouteApi('__root__');

/** The branding the root route loaded (T-BRAND-002); the bundled Wassel identity until then. */
export function useBranding(): Branding {
  return (root.useLoaderData() as Branding | undefined) ?? WASSEL_BRANDING;
}

/** This console's name in the current language, e.g. "Wassel Admin" / "إدارة وصّل". */
export function useAppName(): string {
  return appName(useBranding(), APP, useLocale());
}

export const APP = 'merchant' as const;
