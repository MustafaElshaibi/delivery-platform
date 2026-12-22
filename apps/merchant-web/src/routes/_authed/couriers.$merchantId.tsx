import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Notice, SelectField, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { type MembershipView, useMemberships } from '../../lib/branch';
import { branchList, canEnd, courierState, parsePhone, stateTone } from '../../lib/couriers';
import { useHydrated } from '../../lib/use-hydrated';
import {
  endCourier,
  listCouriers,
  listNominations,
  nominateCourier,
  revokeNomination,
} from '../../server/couriers.functions';

/**
 * The merchant's own couriers (T-DELIVERY-011, ADR-0041), for members with `couriers.manage`.
 * The API checks the capability and the member's branches again on every call; nominating and
 * ending an employment ask for a recent sign-in (the shared dialog, then repeat the action).
 */
export const Route = createFileRoute('/_authed/couriers/$merchantId')({
  component: CouriersPage,
});

type Courier = components['schemas']['MerchantCourierDto'];
type Nomination = components['schemas']['CourierNominationDto'];
type Vehicle = 'MOTORCYCLE' | 'CAR' | 'BICYCLE' | 'ON_FOOT';
const VEHICLES: Vehicle[] = ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'];

const couriersKey = (merchantId: string) => ['couriers', merchantId];
const nominationsKey = (merchantId: string) => ['courier-nominations', merchantId];

function useDateTime() {
  const locale = useLocale();
  return (value: unknown) =>
    new Intl.DateTimeFormat(intlLocale(locale), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(String(value)));
}

function CouriersPage() {
  const t = useT();
  const describe = useDescribeError();
  const { merchantId } = Route.useParams();
  const memberships = useMemberships();

  if (memberships.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (memberships.isError) return <Alert>{t.home.loadFailed}</Alert>;
  if (!memberships.data.ok) return <Alert>{describe(memberships.data.error)}</Alert>;
  const membership = memberships.data.value.find((m) => m.merchantId === merchantId);
  if (!membership?.capabilities.includes('couriers.manage')) {
    return <Alert>{t.errors.FORBIDDEN}</Alert>;
  }

  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm underline">
        {t.branch.back}
      </Link>
      <h1 className="text-2xl font-semibold">{t.couriers.title(membership.merchantName)}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.couriers.intro}</p>
      <CourierList membership={membership} />
      <Nominations membership={membership} />
      <NominateCard membership={membership} />
    </div>
  );
}

function CourierList({ membership }: { membership: MembershipView }) {
  const t = useT();
  const describe = useDescribeError();
  const { merchantId } = membership;
  const listFn = useServerFn(listCouriers);
  const couriers = useQuery({
    queryKey: couriersKey(merchantId),
    queryFn: () => listFn({ data: { merchantId } }),
    staleTime: 0, // availability and approval change outside this page
  });
  const [ended, setEnded] = useState<string | null>(null);

  return (
    <Card title={t.couriers.list}>
      {ended && (
        <div className="mb-3">
          <Notice>{ended}</Notice>
        </div>
      )}
      {couriers.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {couriers.isError && <Alert>{t.couriers.loadFailed}</Alert>}
      {couriers.data && !couriers.data.ok && <Alert>{describe(couriers.data.error)}</Alert>}
      {couriers.data?.ok && couriers.data.value.length === 0 && (
        <p className="text-sm text-slate-500">{t.couriers.none}</p>
      )}
      {couriers.data?.ok && couriers.data.value.length > 0 && (
        <ul className="divide-y divide-slate-100" data-testid="couriers">
          {couriers.data.value.map((c) => (
            <CourierRow key={c.courierId} courier={c} membership={membership} onEnded={setEnded} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function CourierRow({
  courier,
  membership,
  onEnded,
}: {
  courier: Courier;
  membership: MembershipView;
  onEnded: (message: string) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const endFn = useServerFn(endCourier);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const state = courierState(courier);
  const name = courier.displayName || t.couriers.unnamed;
  const end = useMutation({
    mutationFn: () =>
      endFn({
        data: { merchantId: membership.merchantId, courierId: courier.courierId, reason },
      }),
    onSuccess: async (r) => {
      if (r.ok) {
        setOpen(false);
        setReason('');
        onEnded(t.couriers.ended(name));
      }
      // A refusal can mean the list is out of date (a delivery was just assigned).
      await queryClient.invalidateQueries({ queryKey: couriersKey(membership.merchantId) });
    },
  });

  return (
    <li className="space-y-2 py-3 text-sm" data-testid={`courier-${courier.courierId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-medium">
          <bdi>{name}</bdi>
        </span>
        <bdi dir="ltr" className="font-mono text-slate-600">
          {courier.phone ?? '—'}
        </bdi>
        <span data-testid="courier-state" data-status={state}>
          <Badge tone={stateTone(state)}>{t.couriers.state[state] ?? state}</Badge>
        </span>
        {state === 'APPROVED' && (
          <span className="text-slate-500">
            {courier.availability === 'AVAILABLE' ? t.couriers.online : t.couriers.offline}
          </span>
        )}
        {courier.holdsDelivery && <Badge tone="amber">{t.couriers.onDelivery}</Badge>}
        <span className="text-slate-500">
          {t.couriers.vehicles[courier.vehicleType] ?? courier.vehicleType}
        </span>
        <span className="text-slate-500">{branchList(courier, membership.stores, t.couriers)}</span>
        {canEnd(courier) && (
          <Button variant="ghost" className="ms-auto" onClick={() => setOpen((v) => !v)}>
            {open ? t.common.close : t.couriers.end}
          </Button>
        )}
      </div>
      {open && canEnd(courier) && (
        <form
          className="space-y-3 rounded-lg bg-slate-50 p-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            end.mutate();
          }}
        >
          <p className="text-slate-700">{t.couriers.endWarning(name)}</p>
          {courier.holdsDelivery && <Alert>{t.couriers.endBlocked}</Alert>}
          <TextField
            label={t.couriers.endReason}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
          {end.data && !end.data.ok && <Alert>{describe(end.data.error)}</Alert>}
          <Button
            type="submit"
            variant="danger"
            disabled={
              !hydrated || end.isPending || courier.holdsDelivery || reason.trim().length < 3
            }
          >
            {t.couriers.endConfirm}
          </Button>
        </form>
      )}
    </li>
  );
}

function Nominations({ membership }: { membership: MembershipView }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const when = useDateTime();
  const queryClient = useQueryClient();
  const { merchantId } = membership;
  const listFn = useServerFn(listNominations);
  const revokeFn = useServerFn(revokeNomination);
  const nominations = useQuery({
    queryKey: nominationsKey(merchantId),
    queryFn: () => listFn({ data: { merchantId } }),
    staleTime: 0, // the person answers from their own account
  });
  const revoke = useMutation({
    mutationFn: (nominationId: string) => revokeFn({ data: { merchantId, nominationId } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: nominationsKey(merchantId) }),
  });
  const phoneOf = (n: Nomination) => <bdi dir="ltr">{n.phone}</bdi>;

  return (
    <Card title={t.couriers.nominations}>
      {revoke.data && !revoke.data.ok && <Alert>{describe(revoke.data.error)}</Alert>}
      {nominations.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {nominations.isError && <Alert>{t.couriers.loadFailed}</Alert>}
      {nominations.data && !nominations.data.ok && (
        <Alert>{describe(nominations.data.error)}</Alert>
      )}
      {nominations.data?.ok && nominations.data.value.length === 0 && (
        <p className="text-sm text-slate-500">{t.couriers.noNominations}</p>
      )}
      {nominations.data?.ok && nominations.data.value.length > 0 && (
        <ul className="divide-y divide-slate-100" data-testid="nominations">
          {nominations.data.value.map((n) => (
            <li
              key={n.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm"
              data-testid={`nomination-${n.id}`}
            >
              {n.displayName && (
                <span className="font-medium">
                  <bdi>{n.displayName}</bdi>
                </span>
              )}
              <span className="font-mono text-slate-600">{phoneOf(n)}</span>
              <span data-status={n.status} data-testid="nomination-status">
                <Badge tone={n.status === 'PENDING' ? 'amber' : 'slate'}>
                  {t.couriers.nominationStatus[n.status] ?? n.status}
                </Badge>
              </span>
              <span className="text-slate-500">
                {t.couriers.vehicles[n.vehicleType] ?? n.vehicleType}
              </span>
              <span className="text-slate-500">{branchList(n, membership.stores, t.couriers)}</span>
              {n.status === 'PENDING' && (
                <>
                  <span className="text-xs text-slate-500">
                    {t.couriers.expires(when(n.expiresAt))}
                  </span>
                  <Button
                    variant="ghost"
                    className="ms-auto"
                    disabled={!hydrated || revoke.isPending}
                    onClick={() => {
                      if (window.confirm(t.couriers.confirmRevoke(n.phone))) revoke.mutate(n.id);
                    }}
                  >
                    {t.couriers.revoke}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function NominateCard({ membership }: { membership: MembershipView }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const when = useDateTime();
  const queryClient = useQueryClient();
  const nominateFn = useServerFn(nominateCourier);
  const { merchantId, stores } = membership;
  const [phone, setPhone] = useState('');
  const [vehicle, setVehicle] = useState<Vehicle>('MOTORCYCLE');
  // Only a member of every branch may nominate for all of them (the API refuses others).
  const [everyBranch, setEveryBranch] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const allBranches = membership.allBranches && everyBranch;
  const number = parsePhone(phone);
  const nominate = useMutation({
    mutationFn: () =>
      nominateFn({
        data: {
          merchantId,
          phone: number ?? '',
          allBranches,
          storeIds: allBranches ? [] : chosen,
          vehicleType: vehicle,
        },
      }),
    onSuccess: async (r) => {
      if (r.ok) {
        setPhone('');
        setChosen([]);
        await queryClient.invalidateQueries({ queryKey: nominationsKey(merchantId) });
      }
    },
  });
  const created = nominate.data?.ok ? nominate.data.value : null;

  return (
    <Card title={t.couriers.nominateTitle}>
      {stores.length === 0 ? (
        <p className="text-sm text-slate-500">{t.couriers.noBranches}</p>
      ) : (
        <form
          className="space-y-4"
          noValidate
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            nominate.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t.couriers.phoneField}
              type="tel"
              dir="ltr"
              autoComplete="off"
              value={phone}
              hint={t.couriers.phoneHint}
              errors={phone.trim() && !number ? [t.couriers.phoneInvalid] : []}
              onChange={(e) => setPhone(e.target.value)}
            />
            <SelectField
              label={t.couriers.vehicle}
              value={vehicle}
              onChange={(e) => setVehicle(e.target.value as Vehicle)}
            >
              {VEHICLES.map((v) => (
                <option key={v} value={v}>
                  {t.couriers.vehicles[v]}
                </option>
              ))}
            </SelectField>
          </div>
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium text-slate-700">{t.couriers.branches}</legend>
            {membership.allBranches && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={everyBranch}
                  onChange={(e) => setEveryBranch(e.target.checked)}
                />
                {t.couriers.allBranchesFuture}
              </label>
            )}
            {!allBranches &&
              stores.map((s) => (
                <label key={s.id} className="ms-6 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={chosen.includes(s.id)}
                    onChange={(e) =>
                      setChosen(
                        e.target.checked ? [...chosen, s.id] : chosen.filter((id) => id !== s.id),
                      )
                    }
                  />
                  {s.name}
                </label>
              ))}
            {!allBranches && chosen.length === 0 && (
              <p className="text-xs text-slate-500">{t.couriers.chooseBranches}</p>
            )}
          </fieldset>
          {nominate.data && !nominate.data.ok && <Alert>{describe(nominate.data.error)}</Alert>}
          <Button
            type="submit"
            disabled={
              !hydrated || nominate.isPending || !number || (!allBranches && chosen.length === 0)
            }
          >
            {t.couriers.nominate}
          </Button>
        </form>
      )}
      {created && (
        <div className="mt-4">
          <Notice>{t.couriers.nominated(when(created.expiresAt))}</Notice>
        </div>
      )}
    </Card>
  );
}
