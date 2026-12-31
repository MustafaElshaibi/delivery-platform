import { Link } from '@tanstack/react-router';
import { useT } from '../i18n/i18n';
import { sortWork, type StaffWork, WORK } from '../lib/staff-work';
import { Icon } from './icon';
import { Rolling } from './rolling';
import { Badge } from './ui';

/**
 * What waits for this person, by area. Work that waits is a line leading to the page where it is
 * done; what is clear is named in one quiet line, so nobody wonders whether it was counted.
 */
export function WorkList({ work }: { work: readonly StaffWork[] }) {
  const t = useT();
  const { waiting, clear } = sortWork(work);
  return (
    <div className="space-y-5">
      {waiting.length === 0 && (
        <p className="flex items-center gap-3" data-testid="all-clear">
          <Icon name="check" className="text-success" />
          {t.overview.allClear}
        </p>
      )}
      {waiting.map(({ area, items }) => (
        <section key={area} aria-labelledby={`work-${area}`}>
          <h3 id={`work-${area}`} className="ws-caption ws-muted mb-1 px-3">
            {t.overview.areas[area]}
          </h3>
          <ul>
            {items.map(({ key, count, urgent }) => {
              const place = WORK[key];
              return (
                <li key={key}>
                  <Link
                    to={place.to}
                    search={place.search as never}
                    className="work-link"
                    data-testid={`work-${key}`}
                  >
                    <span
                      className={`grid size-10 flex-none place-items-center rounded-control ${
                        urgent ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning'
                      }`}
                    >
                      <Icon name={place.icon} />
                    </span>
                    <span className="min-w-0 flex-1 ws-body-sm">{t.overview.work[key] ?? key}</span>
                    {!!urgent && urgent < count && (
                      <Badge tone="bad">{t.overview.urgent(urgent)}</Badge>
                    )}
                    <span className="ws-title ws-num">
                      <Rolling value={count} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {waiting.length > 0 && clear.length > 0 && (
        <p className="ws-body-sm ws-muted">
          {t.overview.clear} {clear.map((key) => t.overview.work[key] ?? key).join(' · ')}
        </p>
      )}
    </div>
  );
}
