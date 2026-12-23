import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { Button } from './ui';

/** A labelled filter list whose first entry means "any". */
export function Filter({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  const t = useT();
  return (
    <label className="ws-field">
      <span className="ws-field__label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="ws-input">
        <option value="">{t.directory.any}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function useYesNo(): { value: string; label: string }[] {
  const t = useT();
  return [
    { value: 'true', label: t.directory.yes },
    { value: 'false', label: t.common.no },
  ];
}

export function LoadMore({
  show,
  busy,
  onClick,
}: {
  show: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  const t = useT();
  if (!show) return null;
  return (
    <Button type="button" variant="ghost" disabled={busy} onClick={onClick}>
      {t.directory.more}
    </Button>
  );
}

export function useFormatDate() {
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' });
  return (value: string | Date) => format.format(new Date(value));
}
