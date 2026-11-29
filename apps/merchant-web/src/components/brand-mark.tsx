import { useAppName, useBranding } from '../lib/branding';

/** The platform's logo (when one is set) and this console's name, from the branding. */
export function BrandMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const branding = useBranding();
  const name = useAppName();
  const logo = branding.assets.logoLight;
  return (
    <span className="inline-flex items-center gap-2" data-testid="brand-mark">
      {logo && <img src={logo} alt="" className={size === 'lg' ? 'h-10 w-auto' : 'h-6 w-auto'} />}
      <span
        className={
          size === 'lg'
            ? 'text-lg font-semibold text-brand-primary'
            : 'font-semibold text-brand-primary'
        }
      >
        {name}
      </span>
    </span>
  );
}
