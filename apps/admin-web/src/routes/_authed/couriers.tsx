import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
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

const TABS: { status: Status; label: string }[] = [
  { status: 'APPLIED', label: 'Applications' },
  { status: 'APPROVED', label: 'Approved' },
  { status: 'SUSPENDED', label: 'Suspended' },
  { status: 'REJECTED', label: 'Rejected' },
];

const DECISIONS: Record<Status, { decision: Decision; label: string; danger?: boolean }[]> = {
  APPLIED: [
    { decision: 'approve', label: 'Approve' },
    { decision: 'reject', label: 'Reject', danger: true },
  ],
  APPROVED: [{ decision: 'suspend', label: 'Suspend', danger: true }],
  SUSPENDED: [{ decision: 'reinstate', label: 'Reinstate' }],
  REJECTED: [],
};

const VEHICLE: Record<string, string> = {
  MOTORCYCLE: 'Motorcycle',
  CAR: 'Car',
  BICYCLE: 'Bicycle',
  ON_FOOT: 'On foot',
};

const couriersKey = (status: Status) => ['admin-couriers', status];

function CouriersPage() {
  const [tab, setTab] = useState<Status>('APPLIED');
  const listFn = useServerFn(listCouriers);
  const citiesFn = useServerFn(listCities);
  const couriers = useQuery({
    queryKey: couriersKey(tab),
    queryFn: () => listFn({ data: { status: tab } }),
    staleTime: 0, // availability changes outside this page
  });
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => citiesFn() });
  const cityName = (id: string) => {
    const c = cities.data?.ok ? cities.data.cities.find((x) => x.id === id) : undefined;
    return c ? `${c.nameEn} (${c.code})` : '—';
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Couriers</h1>
      <div className="flex gap-2" role="tablist" aria-label="Courier status">
        {TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            aria-selected={tab === t.status}
            onClick={() => setTab(t.status)}
            className={`rounded-full px-4 py-1.5 text-sm ${
              tab === t.status ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 shadow-sm'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <Card>
        {couriers.isPending && <p className="text-sm text-slate-500">Loading…</p>}
        {couriers.data && !couriers.data.ok && (
          <Alert>{describeFailure(couriers.data.error)}</Alert>
        )}
        {couriers.data?.ok && couriers.data.value.length === 0 && (
          <p className="text-sm text-slate-500">
            {tab === 'APPLIED' ? 'No applications waiting.' : 'Nobody here.'}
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
  const choices = DECISIONS[courier.status as Status] ?? [];
  const online = courier.status === 'APPROVED' && courier.availability === 'AVAILABLE';
  const { profile } = Route.useRouteContext();
  const canSeeCash = hasPermission(profile, 'courier_cash.read');

  return (
    <li className="space-y-3 py-4 text-sm" data-testid={`courier-${courier.userId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-medium">{courier.displayName || 'Unnamed'}</span>
        <span className="font-mono text-slate-600">{courier.phone ?? '—'}</span>
        <span>{city}</span>
        <span>{VEHICLE[courier.vehicleType] ?? courier.vehicleType}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-xs ${
            online ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'
          }`}
          data-testid="courier-availability"
        >
          {online ? 'Online' : 'Offline'}
        </span>
        <span className="ml-auto text-xs text-slate-500" data-testid="courier-status">
          {courier.status}
        </span>
      </div>
      <p className="text-xs text-slate-500">
        Applied {new Date(courier.createdAt).toLocaleDateString()}
        {courier.location &&
          ` · last location ${formatAge(String(courier.location.recordedAt))} ago`}
        {courier.statusReason && ` · reason: ${courier.statusReason}`}
        {canSeeCash && courier.status !== 'APPLIED' && (
          <>
            {' · '}
            <Link to="/courier-cash" search={{ id: courier.userId }} className="underline">
              Cash and limit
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
              label="Reason (recorded in the audit log)"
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
              {c.label}
            </Button>
          ))}
        </form>
      )}
      {decide.data && !decide.data.ok && <Alert>{describeFailure(decide.data.error)}</Alert>}
    </li>
  );
}
