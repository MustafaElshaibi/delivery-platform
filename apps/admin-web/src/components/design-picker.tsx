import { useLocale, useT } from '../i18n/i18n';
import { type Design, DESIGNS, designWorks, type Row } from '../lib/map-form';

const pictures = import.meta.glob<string>('../assets/map-designs/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});
const picture = (design: Design, theme: 'light' | 'dark', locale: string) =>
  pictures[`../assets/map-designs/${design}-${theme}-${locale}.webp`];

/** The look of our own map, by picture: light and dark, in the reader's language. */
export function DesignPicker({ row, onChange }: { row: Row; onChange: (design: Design) => void }) {
  const t = useT();
  const locale = useLocale();
  return (
    <fieldset className="md:col-span-2" data-testid="map-design">
      <legend className="ws-field__label">{t.maps.design}</legend>
      <div className="mt-1 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {DESIGNS.map((design) => (
          <label
            key={design}
            className="flex cursor-pointer flex-col gap-2 rounded-card border border-border p-2 has-[:checked]:border-primary has-[:checked]:bg-primary-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
          >
            <span className="grid grid-cols-2 overflow-hidden rounded-control">
              {(['light', 'dark'] as const).map((theme) => (
                <img
                  key={theme}
                  src={picture(design, theme, locale)}
                  alt=""
                  width={240}
                  height={200}
                  className="h-28 w-full object-cover"
                />
              ))}
            </span>
            <span className="flex items-center gap-2 font-semibold">
              <input
                type="radio"
                name="map-design"
                value={design}
                checked={row.design === design}
                onChange={() => onChange(design)}
              />
              {t.maps.designs[design].name}
            </span>
            <span className="ws-body-sm text-text-muted">{t.maps.designs[design].hint}</span>
          </label>
        ))}
      </div>
      <p className="mt-2 ws-body-sm text-text-muted">
        {designWorks(row) ? t.maps.designSaved : t.maps.designIgnored}{' '}
        {'© OpenStreetMap contributors, Protomaps'}
      </p>
    </fieldset>
  );
}
