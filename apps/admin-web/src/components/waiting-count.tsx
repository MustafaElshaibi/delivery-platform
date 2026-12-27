import { useT } from '../i18n/i18n';

/** How many things wait behind a link: the number for the eye, a phrase for a screen reader. */
export function WaitingCount({ count, className = '' }: { count: number; className?: string }) {
  const t = useT();
  if (count === 0) return null;
  return (
    <span className={`ws-badge ws-badge--warning ws-num ${className}`}>
      <span aria-hidden>{count > 999 ? '999+' : count}</span>
      <span className="sr-only">{t.overview.waiting(count)}</span>
    </span>
  );
}
