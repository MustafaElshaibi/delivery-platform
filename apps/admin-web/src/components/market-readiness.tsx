import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useT } from '../i18n/i18n';
import { hasPermission } from '../lib/permissions';
import { marketReadiness } from '../server/geo.functions';
import { Alert, Badge, buttonClass, Loading } from './ui';

/** The page where each missing item is set, and who may open it. */
const WHERE = {
  paymentMethods: { to: '/policies', needs: 'policies.read' },
  cashLimit: { to: '/policies', needs: 'policies.read' },
  deliveryFee: { to: '/delivery-fees', needs: 'pricing.manage' },
  commission: { to: '/commission', needs: 'pricing.manage' },
  courierPayout: { to: '/courier-pay', needs: 'policies.read' },
  verificationProvider: { to: '/communications', needs: 'communications.manage' },
} as const;

/** What a market still needs before a super administrator can activate it (D-004). */
export function MarketReadinessPanel({
  market,
  profile,
}: {
  market: { id: string; code: string };
  profile: Parameters<typeof hasPermission>[0];
}) {
  const t = useT();
  const describe = useDescribeError();
  const readFn = useServerFn(marketReadiness);
  const query = useQuery({
    queryKey: ['admin-geo-readiness', market.id],
    queryFn: () => readFn({ data: { marketId: market.id } }),
    // Always as it is now: the items are set on other pages, often by other people.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const result = query.data;
  const texts = t.geo.readiness.items as Record<string, { ok: string; missing: string }>;
  const missing = result?.ok ? result.items.filter((i) => !i.ok).length : 0;
  return (
    <section
      className="space-y-3 rounded-control bg-surface-sunken p-4 text-start"
      data-testid="market-readiness"
    >
      <h4 className="font-semibold">{t.geo.readiness.title(market.code)}</h4>
      {query.isPending && <Loading>{t.common.loading}</Loading>}
      {query.isError && <Alert>{t.geo.readiness.failed}</Alert>}
      {result && !result.ok && <Alert>{describe(result.error)}</Alert>}
      {result?.ok && (
        <>
          <p className="ws-body-sm">
            {result.ready ? t.geo.readiness.ready : t.geo.readiness.notReady(missing)}
          </p>
          <ul className="divide-y divide-border ws-body-sm">
            {result.items.map((item) => {
              const text = texts[item.key];
              const where = WHERE[item.key as keyof typeof WHERE];
              return (
                <li
                  key={item.key}
                  className="flex flex-wrap items-center gap-3 py-2"
                  data-testid={`readiness-${item.key}`}
                  data-ok={item.ok}
                >
                  <Badge tone={item.ok ? 'good' : 'warn'}>
                    {item.ok ? t.geo.readiness.done : t.geo.readiness.missing}
                  </Badge>
                  <span className="min-w-0 flex-1">
                    {/* An item this console does not know yet: the API's own English words. */}
                    {text ? text[item.ok ? 'ok' : 'missing'] : <bdi>{item.message}</bdi>}
                  </span>
                  {!item.ok && where && hasPermission(profile, where.needs) && (
                    <Link
                      to={where.to}
                      search={
                        where.to === '/policies'
                          ? { scope: 'MARKET', subjectId: market.id }
                          : where.to === '/communications'
                            ? {}
                            : { marketId: market.id }
                      }
                      className={buttonClass({ variant: 'ghost', size: 'sm' })}
                    >
                      {t.geo.readiness.open}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
