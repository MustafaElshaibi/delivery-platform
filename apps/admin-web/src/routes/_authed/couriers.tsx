import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Badge, Filter } from '../../components/directory';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { formatAge } from '../../lib/delivery-labels';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { decideCourier, listCouriers } from '../../server/deliveries.functions';
import { listCities } from '../../server/geo.functions';

/**
 * Courier applications and status (T-WEB-013, D-022). Approving grants the COURIER role;
 * suspending ends courier-app sessions at once. Every decision needs a reason (audited).
 */
export const Route = createFileRoute('/_authed/couriers')({
  // Navigation UX only: the API refuses every call without couriers.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'couriers.manage')) throw redirect({ to: '/' });
  },
  component: CouriersPage,
});

type Courier = components['schemas']['CourierDto'];
type Status = 'APPLIED' | 'APPROVED' | 'SUSPENDED' | 'REJECTED';
type Decision = 'approve' | 'reject' | 'suspend' | 'reinstate';

const TABS: Status[] = ['APPLIED', 'APPROVED', 'SUSPENDED', 'REJECTED'];

const DECISIONS: Record<Status, { decision: Decision; danger?: boolean }[]> = {
  APPLIED: [{ decision: 'approve' }, { decision: 'reject', danger: true }],
  APPROVED: [{ decision: 'suspend', danger: true }],
  SUSPENDED: [{ decision: 'reinstate' }],
  REJECTED: [],
};

type Kind = '' | 'PLATFORM' | 'MERCHANT';

const couriersKey = (status: Status, kind: Kind) => ['admin-couriers', status, kind];

function CouriersPage() {
  const t = useT();
  const describe = useDescribeError();
  const [tab, setTab] = useState<Status>('APPLIED');
  const [kind, setKind] = useState<Kind>('');
  const listFn = useServerFn(listCouriers);
  const citiesFn = useServerFn(listCities);
  const couriers = useQuery({
    queryKey: couriersKey(tab, kind),
    queryFn: () => listFn({ data: { status: tab, ...(kind ? { kind } : {}) } }),
    staleTime: 0, // availability changes outside this page
  });
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => citiesFn() });
  const cityName = (id: string) => {
    const c = cities.data?.ok ? cities.data.cities.find((x) => x.id === id) : undefined;
    return c ? `${c.nameEn} (${c.code})` : '—';
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.couriers.title}</h1>
      <div className="flex gap-2" role="tablist" aria-label={t.couriers.statusTabs}>
        {TABS.map((status) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={tab === status}
            onClick={() => setTab(status)}
            className={`rounded-full px-4 py-1.5 text-sm ${
              tab === status ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 shadow-sm'
            }`}
          >
            {t.couriers.tabs[status] ?? status}
          </button>
        ))}
      </div>
      <div className="max-w-xs">
        <Filter
          label={t.merchantCouriers.kindFilter}
          value={kind}
          onChange={(value) => setKind(value as Kind)}
          options={(['PLATFORM', 'MERCHANT'] as const).map((k) => ({
            value: k,
            label: t.merchantCouriers.kind[k] ?? k,
          }))}
        />
      </div>
      <Card>
        {couriers.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {couriers.data && !couriers.data.ok && <Alert>{describe(couriers.data.error)}</Alert>}
        {couriers.data?.ok && couriers.data.value.length === 0 && (
          <p className="text-sm text-slate-500">
            {tab === 'APPLIED' ? t.couriers.noApplications : t.couriers.nobody}
          </p>
        )}
        {couriers.data?.ok && couriers.data.value.length > 0 && (
          <ul className="divide-y divide-slate-100" data-testid="couriers">
            {couriers.data.value.map((c) => (
              <CourierRow key={c.userId} courier={c} city={cityName(c.cityId)} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function CourierRow({ courier, city }: { courier: Courier; city: string }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const decideFn = useServerFn(decideCourier);
  const [reason, setReason] = useState('');
  const decide = useMutation({
    mutationFn: (decision: Decision) =>
      decideFn({ data: { courierId: courier.userId, decision, reason } }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setReason('');
      await queryClient.invalidateQueries({ queryKey: ['admin-couriers'] });
    },
  });
  const merchant = courier.kind === 'MERCHANT';
  const ended = Boolean(courier.employmentEndedAt);
  // An ended employment is final: the API refuses to reinstate it.
  const choices = ended ? [] : (DECISIONS[courier.status as Status] ?? []);
  const online = courier.status === 'APPROVED' && courier.availability === 'AVAILABLE';
  const { profile } = Route.useRouteContext();
  const canSeeCash = hasPermission(profile, 'courier_cash.read');
  const applied = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' }).format(
    new Date(courier.createdAt),
  );

  return (
    <li className="space-y-3 py-4 text-sm" data-testid={`courier-${courier.userId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-medium">{courier.displayName || t.couriers.unnamed}</span>
        <bdi dir="ltr" className="font-mono text-slate-600">
          {courier.phone ?? '—'}
        </bdi>
        <span>{city}</span>
        <span>{t.vehicle[courier.vehicleType] ?? courier.vehicleType}</span>
        <span data-testid="courier-kind" data-kind={courier.kind}>
          <Badge>{t.merchantCouriers.kind[courier.kind] ?? courier.kind}</Badge>
        </span>
        {merchant && courier.employerName && (
          <bdi>{t.merchantCouriers.worksFor(courier.employerName)}</bdi>
        )}
        {ended && <Badge tone="warn">{t.merchantCouriers.employmentEnded}</Badge>}
        <span
          className={`rounded-full px-2 py-0.5 text-xs ${
            online ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'
          }`}
          data-testid="courier-availability"
          data-online={String(online)}
        >
          {online ? t.couriers.online : t.couriers.offline}
        </span>
        <span
          className="ms-auto text-xs text-slate-500"
          data-testid="courier-status"
          data-status={courier.status}
        >
          {t.courierStatus[courier.status] ?? courier.status}
        </span>
      </div>
      <p className="text-xs text-slate-500">
        {t.couriers.applied(applied)}
        {courier.location &&
          t.couriers.lastLocation(formatAge(t, String(courier.location.recordedAt)))}
        {courier.statusReason && t.couriers.reasonNote(courier.statusReason)}
        {canSeeCash && !merchant && courier.status !== 'APPLIED' && (
          <>
            {' · '}
            <Link to="/courier-cash" search={{ id: courier.userId }} className="underline">
              {t.couriers.cashAndLimit}
            </Link>
          </>
        )}
      </p>
      {choices.length > 0 && (
        <form
          className="flex flex-wrap items-end gap-3"
          noValidate
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="min-w-64 flex-1">
            <TextField
              label={t.couriers.auditReason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          {choices.map((c) => (
            <Button
              key={c.decision}
              type="button"
              variant={c.danger ? 'danger' : 'primary'}
              disabled={!hydrated || decide.isPending || reason.trim().length < 3}
              onClick={() => decide.mutate(c.decision)}
            >
              {t.couriers.decisions[c.decision]}
            </Button>
          ))}
        </form>
      )}
      {decide.data && !decide.data.ok && <Alert>{describe(decide.data.error)}</Alert>}
    </li>
  );
}
