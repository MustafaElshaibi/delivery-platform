import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { listCities } from '../../server/geo.functions';
import {
  createStore,
  getMerchant,
  inviteMember,
  setMerchantStatus,
  setStoreSuspension,
} from '../../server/merchants.functions';

export const Route = createFileRoute('/_authed/merchants/$merchantId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'merchants.manage')) throw redirect({ to: '/' });
  },
  component: MerchantPage,
});

/** Status actions offered per current status (the API enforces the same transitions). */
const ACTIONS: Record<
  string,
  { status: 'ACTIVE' | 'SUSPENDED' | 'REJECTED'; label: string; danger?: boolean }[]
> = {
  PENDING_REVIEW: [
    { status: 'ACTIVE', label: 'Approve' },
    { status: 'REJECTED', label: 'Reject', danger: true },
  ],
  ACTIVE: [{ status: 'SUSPENDED', label: 'Suspend', danger: true }],
  SUSPENDED: [{ status: 'ACTIVE', label: 'Reactivate' }],
  REJECTED: [],
};

const OPEN_REASON: Record<string, string> = {
  OPEN: 'Open now',
  MERCHANT_NOT_ACTIVE: 'Merchant not active',
  STORE_NOT_ACTIVE: 'Branch not active',
  TEMPORARILY_CLOSED: 'Temporarily closed',
  BUSY: 'Busy',
  OUTSIDE_HOURS: 'Outside opening hours',
};

function MerchantPage() {
  const { merchantId } = Route.useParams();
  const queryClient = useQueryClient();
  const getFn = useServerFn(getMerchant);
  const statusFn = useServerFn(setMerchantStatus);
  const suspendFn = useServerFn(setStoreSuspension);
  const key = ['admin-merchant', merchantId];
  const merchant = useQuery({ queryKey: key, queryFn: () => getFn({ data: { merchantId } }) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const [reason, setReason] = useState('');
  const status = useMutation({
    mutationFn: (to: 'ACTIVE' | 'SUSPENDED' | 'REJECTED') =>
      statusFn({ data: { merchantId, status: to, reason } }),
    onSuccess: async (r) => {
      if (r.ok) {
        setReason('');
        await refresh();
      }
    },
  });
  const suspension = useMutation({
    mutationFn: (input: { storeId: string; suspended: boolean }) =>
      suspendFn({
        data: {
          ...input,
          reason: input.suspended ? 'Suspended by operations' : 'Suspension lifted',
        },
      }),
    onSuccess: async (r) => {
      if (r.ok) await refresh();
    },
  });

  if (merchant.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (merchant.isError) return <Alert>Could not load the merchant. Try again.</Alert>;
  if (!merchant.data.ok) return <Alert>{describeFailure(merchant.data.error)}</Alert>;
  const m = merchant.data.merchant;

  return (
    <div className="space-y-6">
      <Link to="/merchants" className="text-sm underline">
        ← All merchants
      </Link>
      <h1 className="text-2xl font-semibold">
        {m.name}
        {m.nameAr && (
          <span dir="rtl" className="ml-3 text-slate-500">
            {m.nameAr}
          </span>
        )}
      </h1>

      <Card title="Onboarding status">
        <p className="mb-3 text-sm">
          Status: <strong data-testid="merchant-status">{m.status}</strong>
          {m.statusReason && <span className="ml-2 text-slate-500">({m.statusReason})</span>}
        </p>
        {status.data && !status.data.ok && <Alert>{describeFailure(status.data.error)}</Alert>}
        {(ACTIONS[m.status] ?? []).length > 0 && (
          <div className="flex items-end gap-3">
            <div className="flex-1">
              <TextField
                label="Reason (recorded in the audit log)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            {(ACTIONS[m.status] ?? []).map((a) => (
              <Button
                key={a.status}
                variant={a.danger ? 'danger' : 'primary'}
                disabled={status.isPending || reason.trim().length < 3}
                onClick={() => status.mutate(a.status)}
              >
                {a.label}
              </Button>
            ))}
          </div>
        )}
      </Card>

      <Card title="Branches">
        {suspension.data && !suspension.data.ok && (
          <Alert>{describeFailure(suspension.data.error)}</Alert>
        )}
        {m.stores.length === 0 ? (
          <p className="text-sm text-slate-500">No branches yet.</p>
        ) : (
          <table className="w-full text-left text-sm" data-testid="branches">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">Name</th>
                <th>Kind</th>
                <th>Delivery</th>
                <th>Status</th>
                <th>Now</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {m.stores.map((s) => (
                <tr
                  key={s.id}
                  className="border-t border-slate-100"
                  data-testid={`branch-${s.name}`}
                >
                  <td className="py-2">{s.name}</td>
                  <td>{s.kind}</td>
                  <td>{s.deliveryMode}</td>
                  <td data-testid="branch-status">{s.status}</td>
                  <td>{OPEN_REASON[s.openNow.reason] ?? s.openNow.reason}</td>
                  <td className="text-right">
                    <Button
                      variant="ghost"
                      disabled={suspension.isPending}
                      onClick={() =>
                        suspension.mutate({ storeId: s.id, suspended: s.status !== 'SUSPENDED' })
                      }
                    >
                      {s.status === 'SUSPENDED' ? 'Lift suspension' : 'Suspend'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <CreateBranchCard merchantId={merchantId} marketId={m.marketId} onCreated={refresh} />
      <InviteCard merchantId={merchantId} onInvited={refresh} />

      <Card title="Members">
        {m.members.length === 0 ? (
          <p className="text-sm text-slate-500">No members yet. Invite the owner above.</p>
        ) : (
          <ul className="space-y-1 text-sm" data-testid="members">
            {m.members.map((member) => (
              <li key={member.id}>
                {member.displayName} · {member.email} · <strong>{member.role}</strong>
                {member.allBranches ? ' · all branches' : ` · ${member.storeIds.length} branch(es)`}
              </li>
            ))}
          </ul>
        )}
        {m.pendingInvitations.length > 0 && (
          <div className="mt-4 text-sm">
            <p className="font-medium">Pending invitations</p>
            <ul data-testid="pending-invitations">
              {m.pendingInvitations.map((i) => (
                <li key={i.id}>
                  {i.email} · {i.role} · expires {new Date(i.expiresAt).toLocaleString('en-GB')}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </div>
  );
}

function CreateBranchCard({
  merchantId,
  marketId,
  onCreated,
}: {
  merchantId: string;
  marketId: string;
  onCreated: () => Promise<void>;
}) {
  const hydrated = useHydrated();
  const citiesFn = useServerFn(listCities);
  const createFn = useServerFn(createStore);
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => citiesFn() });
  // Only cities in the merchant's market (the API refuses others).
  const cityList = cities.data?.ok ? cities.data.cities.filter((c) => c.marketId === marketId) : [];
  const [form, setForm] = useState({
    name: '',
    kind: 'RESTAURANT' as 'RESTAURANT' | 'GROCERY',
    cityId: '',
    addressText: '',
    lat: '',
    lng: '',
    deliveryMode: 'PLATFORM_ONLY' as 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
    prepTimeMinutes: '20',
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  const [created, setCreated] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      createFn({
        data: {
          merchantId,
          name: form.name,
          kind: form.kind,
          cityId: form.cityId,
          addressText: form.addressText,
          lat: Number(form.lat),
          lng: Number(form.lng),
          deliveryMode: form.deliveryMode,
          prepTimeMinutes: Number(form.prepTimeMinutes),
        },
      }),
    onSuccess: async (r) => {
      if (!r.ok) return;
      setCreated(form.name);
      setForm({ ...form, name: '', addressText: '' });
      await onCreated();
    },
  });
  const select = (
    id: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    options: [string, string][],
  ) => (
    <div className="text-sm">
      <label htmlFor={id} className="mb-1 block font-medium text-slate-700">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <Card title="Add a branch">
      <form
        className="grid grid-cols-2 gap-4"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          setCreated(null);
          create.mutate();
        }}
      >
        <div className="col-span-2 space-y-2">
          {create.data && !create.data.ok && <Alert>{describeFailure(create.data.error)}</Alert>}
          {created && (
            <p role="status" className="text-sm text-green-700">
              Branch {created} created (paused until the merchant opens it).
            </p>
          )}
        </div>
        <TextField label="Branch name" value={form.name} onChange={set('name')} />
        {select(
          'branch-kind',
          'Kind',
          form.kind,
          (v) => setForm({ ...form, kind: v as typeof form.kind }),
          [
            ['RESTAURANT', 'Restaurant (availability only)'],
            ['GROCERY', 'Grocery (tracked stock)'],
          ],
        )}
        {select('branch-city', 'City', form.cityId, (v) => setForm({ ...form, cityId: v }), [
          ['', 'Choose a city…'],
          ...cityList.map((c) => [c.id, `${c.nameEn} (${c.code})`] as [string, string]),
        ])}
        {select(
          'branch-delivery',
          'Delivery mode',
          form.deliveryMode,
          (v) => setForm({ ...form, deliveryMode: v as typeof form.deliveryMode }),
          [
            ['PLATFORM_ONLY', 'Platform couriers only'],
            ['STORE_ONLY', 'Store couriers only'],
            ['STORE_FIRST_THEN_PLATFORM', 'Store first, then platform'],
          ],
        )}
        <div className="col-span-2">
          <TextField
            label="Address and landmark"
            value={form.addressText}
            onChange={set('addressText')}
          />
        </div>
        <TextField label="Latitude" inputMode="decimal" value={form.lat} onChange={set('lat')} />
        <TextField label="Longitude" inputMode="decimal" value={form.lng} onChange={set('lng')} />
        <TextField
          label="Preparation time (minutes)"
          inputMode="numeric"
          value={form.prepTimeMinutes}
          onChange={set('prepTimeMinutes')}
        />
        <Button
          type="submit"
          disabled={!hydrated || create.isPending || !form.name.trim() || !form.cityId}
          className="col-span-2 justify-self-start"
        >
          Create branch
        </Button>
      </form>
    </Card>
  );
}

function InviteCard({
  merchantId,
  onInvited,
}: {
  merchantId: string;
  onInvited: () => Promise<void>;
}) {
  const hydrated = useHydrated();
  const inviteFn = useServerFn(inviteMember);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'OWNER' | 'MANAGER' | 'STAFF'>('OWNER');
  // The token exists only in this component's memory and is shown once.
  const [issued, setIssued] = useState<{ token: string; email: string } | null>(null);
  const invite = useMutation({
    mutationFn: () => inviteFn({ data: { merchantId, email: email.trim(), role } }),
    onSuccess: async (r) => {
      if (!r.ok) return;
      setIssued({ token: r.token, email: r.email });
      setEmail('');
      await onInvited();
    },
  });

  return (
    <Card title="Invite a member">
      <form
        className="flex items-end gap-3"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          setIssued(null);
          invite.mutate();
        }}
      >
        <div className="flex-1">
          <TextField
            label="Member email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="text-sm">
          <label htmlFor="invite-role" className="mb-1 block font-medium text-slate-700">
            Member role
          </label>
          <select
            id="invite-role"
            value={role}
            onChange={(e) => setRole(e.target.value as typeof role)}
            className="rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="OWNER">Owner</option>
            <option value="MANAGER">Manager</option>
            <option value="STAFF">Staff</option>
          </select>
        </div>
        <Button type="submit" disabled={!hydrated || invite.isPending || !email.includes('@')}>
          Create invitation
        </Button>
      </form>
      {invite.data && !invite.data.ok && (
        <div className="mt-3">
          <Alert>{describeFailure(invite.data.error)}</Alert>
        </div>
      )}
      {issued && (
        <div
          role="status"
          className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm"
        >
          <p className="font-medium">
            Invitation for {issued.email} created. Copy this code now; it is shown only once.
          </p>
          <code data-testid="invitation-token" className="mt-2 block break-all font-mono text-xs">
            {issued.token}
          </code>
          <p className="mt-2 text-slate-700">
            Send it to the person through a trusted channel. They accept it on the merchant portal.
          </p>
        </div>
      )}
    </Card>
  );
}
