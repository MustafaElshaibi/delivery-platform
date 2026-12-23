import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Card } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { hasPermission } from '../../lib/permissions';
import { storeTypeName } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import { listCities, listMarkets } from '../../server/geo.functions';
import { APPLICATION_STATES, listApplications } from '../../server/merchant-applications.functions';
import { listStoreTypes } from '../../server/store-types.functions';

export const Route = createFileRoute('/_authed/applications/')({
  // Navigation UX only: the API refuses every call without merchants.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'merchants.manage')) throw redirect({ to: '/' });
  },
  component: ApplicationsPage,
});

type State = (typeof APPLICATION_STATES)[number];

function ApplicationsPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const listFn = useServerFn(listApplications);
  const marketsFn = useServerFn(listMarkets);
  const citiesFn = useServerFn(listCities);
  const typesFn = useServerFn(listStoreTypes);
  const [state, setState] = useState<State | ''>('PENDING_REVIEW');
  const [marketId, setMarketId] = useState('');
  const [cityId, setCityId] = useState('');
  const [storeType, setStoreType] = useState('');
  const filter = {
    ...(state ? { state } : {}),
    ...(marketId ? { marketId } : {}),
    ...(cityId ? { cityId } : {}),
    ...(storeType ? { storeType } : {}),
  };
  const applications = useQuery({
    queryKey: ['admin-applications', filter],
    queryFn: () => listFn({ data: filter }),
  });
  const markets = useQuery({ queryKey: ['admin-geo-markets'], queryFn: () => marketsFn() });
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => citiesFn() });
  const types = useQuery({ queryKey: ['admin-store-types'], queryFn: () => typesFn() });
  const dates = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' });

  const select = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: { value: string; label: string }[],
  ) => (
    <div className="text-sm">
      <label htmlFor={id} className="mb-1 block font-medium text-slate-700">
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={!hydrated}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
        <option value="">{t.applications.all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.applications.title}</h1>
      <Card>
        <div className="mb-4 grid grid-cols-4 gap-3">
          {select(
            'application-state',
            t.common.status,
            state,
            (v) => setState(v as State | ''),
            APPLICATION_STATES.map((s) => ({ value: s, label: t.applications.state[s] ?? s })),
          )}
          {select(
            'application-market',
            t.merchants.market,
            marketId,
            setMarketId,
            markets.data?.ok
              ? markets.data.markets.map((m) => ({ value: m.id, label: m.code }))
              : [],
          )}
          {select(
            'application-city',
            t.applications.city,
            cityId,
            setCityId,
            cities.data?.ok
              ? cities.data.cities.map((c) => ({
                  value: c.id,
                  label: locale === 'ar' ? c.nameAr : c.nameEn,
                }))
              : [],
          )}
          {select(
            'application-type',
            t.merchant.kind,
            storeType,
            setStoreType,
            types.data?.ok
              ? types.data.types.map((k) => ({ value: k.code, label: storeTypeName(k, locale) }))
              : [],
          )}
        </div>
        {applications.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {applications.data && !applications.data.ok && (
          <Alert>{describe(applications.data.error)}</Alert>
        )}
        {applications.data?.ok && applications.data.applications.length === 0 && (
          <p className="text-sm text-slate-500">{t.applications.empty}</p>
        )}
        {applications.data?.ok && applications.data.applications.length > 0 && (
          <table className="w-full text-start text-sm" data-testid="applications">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start">{t.common.name}</th>
                <th className="text-start">{t.merchant.kind}</th>
                <th className="text-start">{t.applications.city}</th>
                <th className="text-start">{t.applications.applicant}</th>
                <th className="text-start">{t.applications.submitted}</th>
                <th className="text-start">{t.common.status}</th>
              </tr>
            </thead>
            <tbody>
              {applications.data.applications.map((a) => (
                <tr key={a.id} className="border-t border-slate-100">
                  <td className="py-2">
                    <Link
                      to="/applications/$applicationId"
                      params={{ applicationId: a.id }}
                      className="font-medium underline"
                    >
                      <bdi>{a.name}</bdi>
                    </Link>
                  </td>
                  <td>{storeTypeName(a.storeType, locale)}</td>
                  <td>{locale === 'ar' ? a.cityNameAr : a.cityNameEn}</td>
                  <td>
                    <bdi>{a.applicantName}</bdi> <bdi dir="ltr">{a.applicantPhone}</bdi>
                  </td>
                  <td>{dates.format(new Date(a.submittedAt))}</td>
                  <td data-status={a.state}>{t.applications.state[a.state] ?? a.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
