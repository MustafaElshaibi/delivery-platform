import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { Badge } from './ui';

export function TicketStatusBadge({ status }: { status: string }) {
  const t = useT();
  const tone =
    status === 'RESOLVED'
      ? 'good'
      : status === 'OPEN'
        ? 'warn'
        : status === 'IN_PROGRESS'
          ? 'info'
          : 'plain';
  return (
    <span data-status={status}>
      <Badge tone={tone}>{t.support.status[status] ?? status}</Badge>
    </span>
  );
}

export function TicketPriorityBadge({ priority }: { priority: string }) {
  const t = useT();
  const tone = priority === 'URGENT' ? 'bad' : priority === 'HIGH' ? 'warn' : 'plain';
  return (
    <span data-priority={priority}>
      <Badge tone={tone}>{t.support.priority[priority] ?? priority}</Badge>
    </span>
  );
}

/** Date and time in the reader's language. */
export function useFormatTime() {
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  return (value: string | Date) => format.format(new Date(value));
}
