import type { ReactNode } from 'react';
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
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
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

export function Badge({
  tone = 'plain',
  children,
}: {
  tone?: 'plain' | 'warn' | 'good';
  children: ReactNode;
}) {
  const tones = {
    plain: 'bg-slate-100 text-slate-600',
    warn: 'bg-red-100 text-red-800',
    good: 'bg-green-100 text-green-800',
  };
  return <span className={`rounded-full px-2 py-0.5 text-xs ${tones[tone]}`}>{children}</span>;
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
