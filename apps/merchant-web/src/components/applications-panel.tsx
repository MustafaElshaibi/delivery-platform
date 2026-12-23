import type { components } from '@dp/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useLocale, useT } from '../i18n/i18n';
import { documentsStillNeeded } from '../lib/applications';
import { getMyApplications } from '../server/portal.functions';
import { Badge, buttonClass, Card } from './ui';

export type Application = components['schemas']['OwnMerchantApplicationDto'];

/** The caller's store applications that are waiting or were refused (T-MERCHANT-009). */
export function useApplications() {
  const fn = useServerFn(getMyApplications);
  return useQuery({ queryKey: ['my-applications'], queryFn: () => fn() });
}

export function ApplicationsPanel({ applications }: { applications: Application[] }) {
  const t = useT();
  const locale = useLocale();
  return applications.map((a) => {
    const name = locale === 'ar' ? (a.nameAr ?? a.name) : a.name;
    const missing = documentsStillNeeded(a.documents);
    return (
      <Card key={a.id} title={name}>
        <div className="space-y-2 ws-body-sm" data-testid={`application-${a.name}`}>
          <p data-status={a.state}>
            <Badge tone={a.state === 'PENDING_REVIEW' ? 'amber' : 'red'}>
              {t.application.state[a.state] ?? a.state}
            </Badge>
          </p>
          {a.state === 'PENDING_REVIEW' && (
            <>
              <p>{t.application.waiting}</p>
              {missing.length > 0 ? (
                <>
                  <p>{t.application.needed}</p>
                  <ul className="list-inside list-disc">
                    {missing.map((d) => (
                      <li key={d.type}>
                        {t.documents.type[d.type as keyof typeof t.documents.type]}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>{t.application.nothingMissing}</p>
              )}
              <Link
                to="/documents/$merchantId"
                params={{ merchantId: a.merchantId }}
                className={buttonClass({ variant: 'ghost', size: 'sm' })}
              >
                {t.home.documents}
              </Link>
            </>
          )}
          {a.state !== 'PENDING_REVIEW' && (
            <>
              {a.reason && (
                <p>
                  {t.application.reason} <bdi>{a.reason}</bdi>
                </p>
              )}
              <p>{a.mayApplyAgain ? t.application.applyAgain : t.application.limit}</p>
            </>
          )}
        </div>
      </Card>
    );
  });
}
