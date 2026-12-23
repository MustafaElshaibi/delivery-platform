import { useAppName, useBranding } from '../lib/branding';

/** The bag. The same drawing as assets/logos.svg in the design system: change both. */
export function Bag({ className = '' }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 100 100" className={className}>
      <path
        fill="currentColor"
        d="M13 12c0-4 3-7 7-7s7 3 7 7v13a9.5 9.5 0 0 0 19 0c0-2.5 1.5-4 4-4s4 1.5 4 4a9.5 9.5 0 0 0 19 0V12c0-4 3-7 7-7s7 3 7 7v14c0 9 5 14 6 26l2 32c.5 7-4 12-11 12H16c-7 0-11.5-5-11-12l2-32c1-12 6-17 6-26z"
      />
    </svg>
  );
}

/** The platform's logo (the bag until the dashboard has one) and this console's name. */
export function BrandMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const branding = useBranding();
  const name = useAppName();
  // The logo stands on a light ground in both themes, so the light one always fits.
  const logo = branding.assets.logoLight;
  return (
    <span className="inline-flex min-w-0 items-center gap-2" data-testid="brand-mark">
      {logo ? (
        <img
          src={logo}
          alt=""
          className={`w-auto rounded-sm bg-white p-0.5 ${size === 'lg' ? 'h-12' : 'h-8'}`}
        />
      ) : (
        <Bag className={size === 'lg' ? 'size-10' : 'size-7 flex-none text-primary'} />
      )}
      <span className={size === 'lg' ? 'ws-title-lg' : 'ws-title-sm truncate'}>{name}</span>
    </span>
  );
}
