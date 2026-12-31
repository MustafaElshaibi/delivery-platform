import type { MapArea, MapPin } from '@dp/map-web';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useMemo, useState } from 'react';
import { ConsoleMap, parseBoundary } from '../../components/console-map';
import { DocumentsCard } from '../../components/documents-card';
import { StoreAccountCard } from '../../components/store-account-card';
import { LaterSettingsCard } from '../../components/later-settings-card';
import { MemberRemoval } from '../../components/member-removal';
import { ProductsCard } from '../../components/products-card';
import { StorePictures } from '../../components/store-pictures';
import { StoreSettingsCard } from '../../components/store-settings-card';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Loading,
  Notice,
  StatusTag,
  TextField,
} from '../../components/ui';
import { messagesFor, useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import type { Messages } from '../../i18n/messages.en';
import { toAsciiDigits } from '../../lib/digits';
import { hasPermission } from '../../lib/permissions';
import { storeTypeName, typesOfferedIn } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import { listAreas, listCities } from '../../server/geo.functions';
import { storeCoverageMap } from '../../server/maps.functions';
import {
  createStore,
  getMerchant,
  inviteMember,
  setMerchantStatus,
  setStoreSuspension,
  getStoreCoverage,
  setStoreCoverage,
} from '../../server/merchants.functions';
import { listStoreTypes } from '../../server/store-types.functions';

export const Route = createFileRoute('/_authed/merchants/$merchantId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'merchants.manage')) throw redirect({ to: '/' });
  },
  component: MerchantPage,
});

type MerchantAction = 'approve' | 'reject' | 'suspend' | 'reactivate';

/** Status actions offered per current status (the API enforces the same transitions). */
const ACTIONS: Record<
  string,
  { status: 'ACTIVE' | 'SUSPENDED' | 'REJECTED'; action: MerchantAction; danger?: boolean }[]
> = {
  PENDING_REVIEW: [
    { status: 'ACTIVE', action: 'approve' },
    { status: 'REJECTED', action: 'reject', danger: true },
  ],
  ACTIVE: [{ status: 'SUSPENDED', action: 'suspend', danger: true }],
  SUSPENDED: [{ status: 'ACTIVE', action: 'reactivate' }],
  REJECTED: [],
};

const label = (map: Record<string, string>, code: string) => map[code] ?? code;

/** A typed number with any digits ("١٢٫٥" is 12.5); NaN when it is not one. */
const typedNumber = (text: string) => {
  const ascii = toAsciiDigits(text.trim());
  return /^-?\d+(\.\d+)?$/.test(ascii) ? Number(ascii) : NaN;
};

function MerchantPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { merchantId } = Route.useParams();
  const queryClient = useQueryClient();
  const getFn = useServerFn(getMerchant);
  const statusFn = useServerFn(setMerchantStatus);
  const suspendFn = useServerFn(setStoreSuspension);
  const [coverageFor, setCoverageFor] = useState<string | null>(null);
  const [productsFor, setProductsFor] = useState<string | null>(null);
  const [laterFor, setLaterFor] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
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
          // Recorded in the audit log, which staff read in English.
          reason: input.suspended
            ? messagesFor('en').merchant.suspendedByOps
            : messagesFor('en').merchant.suspensionLifted,
        },
      }),
    onSuccess: async (r) => {
      if (r.ok) await refresh();
    },
  });

  if (merchant.isPending) return <Loading shape="table">{t.common.loading}</Loading>;
  if (merchant.isError) return <Alert>{t.merchant.loadFailed}</Alert>;
  if (!merchant.data.ok) return <Alert>{describe(merchant.data.error)}</Alert>;
  const m = merchant.data.merchant;
  const dateTime = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const coverageStore = m.stores.find((s) => s.id === coverageFor) ?? null;
  const productsStore = m.stores.find((s) => s.id === productsFor) ?? null;
  const laterStore = m.stores.find((s) => s.id === laterFor) ?? null;
  const settingsStore = m.stores.find((s) => s.id === settingsFor) ?? null;
  return (
    <div className="space-y-6">
      <BackLink to="/merchants" label={t.merchant.back} />
      <h1 className="ws-title-lg">
        <bdi>{m.name}</bdi>
        {m.nameAr && (
          <bdi dir="rtl" className="ms-3 text-text-muted">
            {m.nameAr}
          </bdi>
        )}
      </h1>

      <Card title={t.merchant.onboarding}>
        <p className="mb-3 ws-body-sm">
          {t.merchant.statusLabel}{' '}
          <strong data-testid="merchant-status" data-status={m.status}>
            <StatusTag status={m.status}>{label(t.merchantStatus, m.status)}</StatusTag>
          </strong>
          {m.statusReason && <span className="ms-2 text-text-muted">({m.statusReason})</span>}
        </p>
        {status.data && !status.data.ok && <Alert>{describe(status.data.error)}</Alert>}
        {(ACTIONS[m.status] ?? []).length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1">
              <TextField
                label={t.merchant.auditReason}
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
                {t.merchant[a.action]}
              </Button>
            ))}
          </div>
        )}
      </Card>

      <StoreAccountCard merchantId={merchantId} />

      <DocumentsCard
        merchantId={merchantId}
        readOnly={m.status === 'REJECTED'}
        onBranchesPaused={refresh}
      />

      <Card title={t.merchant.branches}>
        {suspension.data && !suspension.data.ok && <Alert>{describe(suspension.data.error)}</Alert>}
        {m.stores.length === 0 ? (
          <p className="ws-body-sm text-text-muted">{t.merchant.noBranches}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="branches">
              <thead>
                <tr>
                  <th>{t.common.name}</th>
                  <th>{t.merchant.kind}</th>
                  <th>{t.merchant.delivery}</th>
                  <th>{t.common.status}</th>
                  <th>{t.merchant.now}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {m.stores.map((s) => (
                  <tr key={s.id} data-testid={`branch-${s.name}`}>
                    <td>
                      <bdi>{s.name}</bdi>
                      <StorePictures store={s} onChanged={refresh} />
                    </td>
                    <td>{storeTypeName(s.type, locale)}</td>
                    <td>{label(t.deliveryMode, s.deliveryMode)}</td>
                    <td data-testid="branch-status" data-status={s.status}>
                      <StatusTag status={s.status}>{label(t.storeStatus, s.status)}</StatusTag>
                    </td>
                    <td>{label(t.openReason, s.openNow.reason)}</td>
                    <td className="ws-end">
                      <div className="flex min-w-64 flex-wrap justify-end gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setCoverageFor(coverageFor === s.id ? null : s.id)}
                        >
                          {t.coverage.edit}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setProductsFor(productsFor === s.id ? null : s.id)}
                        >
                          {t.products.open}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setLaterFor(laterFor === s.id ? null : s.id)}
                        >
                          {t.later.store.open}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setSettingsFor(settingsFor === s.id ? null : s.id)}
                        >
                          {t.storeSettings.open}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={suspension.isPending}
                          onClick={() =>
                            suspension.mutate({
                              storeId: s.id,
                              suspended: s.status !== 'SUSPENDED',
                            })
                          }
                        >
                          {s.status === 'SUSPENDED'
                            ? t.merchant.liftSuspension
                            : t.merchant.suspend}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {coverageStore && (
        <CoverageCard
          key={coverageStore.id}
          storeId={coverageStore.id}
          storeName={coverageStore.name}
          cityId={coverageStore.cityId}
          onClose={() => setCoverageFor(null)}
        />
      )}

      {productsStore && (
        <ProductsCard
          key={productsStore.id}
          storeId={productsStore.id}
          storeName={productsStore.name}
          onClose={() => setProductsFor(null)}
        />
      )}

      {laterStore && (
        <LaterSettingsCard
          key={laterStore.id}
          storeId={laterStore.id}
          storeName={laterStore.name}
          onClose={() => setLaterFor(null)}
        />
      )}

      {settingsStore && (
        <StoreSettingsCard
          key={settingsStore.id}
          store={settingsStore}
          onChanged={refresh}
          onClose={() => setSettingsFor(null)}
        />
      )}

      <CreateBranchCard merchantId={merchantId} marketId={m.marketId} onCreated={refresh} />
      <InviteCard merchantId={merchantId} onInvited={refresh} />

      <Card title={t.merchant.members}>
        {removed && <Notice className="mb-3">{t.storeSettings.removed(removed)}</Notice>}
        {m.members.length === 0 ? (
          <p className="ws-body-sm text-text-muted">{t.merchant.noMembers}</p>
        ) : (
          <ul className="divide-y divide-border ws-body-sm" data-testid="members">
            {m.members.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
                <span className="min-w-0 flex-1">
                  <bdi>{member.displayName}</bdi> · <bdi>{member.email}</bdi> ·{' '}
                  <strong>{label(t.memberRole, member.role)}</strong>
                  {' · '}
                  {member.allBranches
                    ? t.merchant.allBranches
                    : t.merchant.someBranches(member.storeIds.length)}
                </span>
                <MemberRemoval
                  merchantId={merchantId}
                  member={member}
                  onRemoved={async () => {
                    setRemoved(member.displayName);
                    await refresh();
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {m.pendingInvitations.length > 0 && (
          <div className="mt-4 ws-body-sm">
            <p className="font-medium">{t.merchant.pendingInvitations}</p>
            <ul data-testid="pending-invitations">
              {m.pendingInvitations.map((i) => (
                <li key={i.id}>
                  <bdi>{i.email}</bdi> · {label(t.memberRole, i.role)} ·{' '}
                  {t.merchant.expires(dateTime.format(new Date(i.expiresAt)))}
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
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const citiesFn = useServerFn(listCities);
  const createFn = useServerFn(createStore);
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => citiesFn() });
  const locale = useLocale();
  const typesFn = useServerFn(listStoreTypes);
  const types = useQuery({ queryKey: ['admin-store-types'], queryFn: () => typesFn() });
  // Only types offered in the merchant's market (the API refuses others).
  const typeList = types.data?.ok ? typesOfferedIn(types.data.types, marketId) : [];
  // Only cities in the merchant's market (the API refuses others).
  const cityList = cities.data?.ok ? cities.data.cities.filter((c) => c.marketId === marketId) : [];
  const [form, setForm] = useState({
    name: '',
    kind: '',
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
          kind: form.kind || typeList[0]!.code,
          cityId: form.cityId,
          addressText: form.addressText,
          lat: typedNumber(form.lat),
          lng: typedNumber(form.lng),
          deliveryMode: form.deliveryMode,
          prepTimeMinutes: typedNumber(form.prepTimeMinutes),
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
    text: string,
    value: string,
    onChange: (v: string) => void,
    options: [string, string][],
  ) => (
    <div className="ws-body-sm">
      <label htmlFor={id} className="ws-field__label">
        {text}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="ws-input">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
  const modes = ['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] as const;

  return (
    <Card title={t.merchant.addBranch}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          setCreated(null);
          create.mutate();
        }}
      >
        <div className="sm:col-span-2 space-y-2">
          {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
          {created && <Notice>{t.merchant.branchCreated(created)}</Notice>}
        </div>
        <TextField label={t.merchant.branchName} value={form.name} onChange={set('name')} />
        {select(
          'branch-kind',
          t.merchant.kind,
          form.kind || (typeList[0]?.code ?? ''),
          (v) => setForm({ ...form, kind: v }),
          typeList.map((type) => [type.code, storeTypeName(type, locale)] as [string, string]),
        )}
        {select(
          'branch-city',
          t.merchant.city,
          form.cityId,
          (v) => setForm({ ...form, cityId: v }),
          [
            ['', t.merchant.chooseCity],
            ...cityList.map((c) => [c.id, `${c.nameEn} (${c.code})`] as [string, string]),
          ],
        )}
        {select(
          'branch-delivery',
          t.merchant.deliveryMode,
          form.deliveryMode,
          (v) => setForm({ ...form, deliveryMode: v as typeof form.deliveryMode }),
          modes.map((mode) => [mode, label(t.deliveryMode, mode)] as [string, string]),
        )}
        <div className="sm:col-span-2">
          <TextField
            label={t.merchant.address}
            value={form.addressText}
            onChange={set('addressText')}
          />
        </div>
        <TextField
          label={t.merchant.latitude}
          inputMode="decimal"
          dir="ltr"
          value={form.lat}
          onChange={set('lat')}
        />
        <TextField
          label={t.merchant.longitude}
          inputMode="decimal"
          dir="ltr"
          value={form.lng}
          onChange={set('lng')}
        />
        <TextField
          label={t.merchant.prepTime}
          inputMode="numeric"
          dir="ltr"
          value={form.prepTimeMinutes}
          onChange={set('prepTimeMinutes')}
        />
        {types.data?.ok && typeList.length === 0 && (
          <p className="sm:col-span-2 ws-body-sm text-text-muted">{t.merchant.noStoreTypes}</p>
        )}
        <Button
          type="submit"
          disabled={
            !hydrated ||
            create.isPending ||
            !form.name.trim() ||
            !form.cityId ||
            typeList.length === 0
          }
          className="sm:col-span-2 justify-self-start"
        >
          {t.merchant.createBranch}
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
  const t: Messages = useT();
  const describe = useDescribeError();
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
    <Card title={t.merchant.inviteTitle}>
      <form
        className="flex flex-wrap items-end gap-3"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          setIssued(null);
          invite.mutate();
        }}
      >
        <div className="min-w-60 flex-1">
          <TextField
            label={t.merchant.memberEmail}
            type="email"
            dir="ltr"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="ws-body-sm">
          <label htmlFor="invite-role" className="ws-field__label">
            {t.merchant.memberRole}
          </label>
          <select
            id="invite-role"
            value={role}
            onChange={(e) => setRole(e.target.value as typeof role)}
            className="ws-input"
          >
            <option value="OWNER">{label(t.memberRole, 'OWNER')}</option>
            <option value="MANAGER">{label(t.memberRole, 'MANAGER')}</option>
            <option value="STAFF">{label(t.memberRole, 'STAFF')}</option>
          </select>
        </div>
        <Button type="submit" disabled={!hydrated || invite.isPending || !email.includes('@')}>
          {t.merchant.createInvitation}
        </Button>
      </form>
      {invite.data && !invite.data.ok && (
        <div className="mt-3">
          <Alert>{describe(invite.data.error)}</Alert>
        </div>
      )}
      {issued && (
        <div role="status" className="mt-4 rounded-control bg-warning-soft p-4 ws-body-sm">
          <p className="font-medium">{t.merchant.issued(issued.email)}</p>
          <code
            data-testid="invitation-token"
            dir="ltr"
            className="mt-2 block break-all font-mono ws-caption"
          >
            {issued.token}
          </code>
          <p className="mt-2 text-text">{t.merchant.sendIt}</p>
        </div>
      )}
    </Card>
  );
}

/**
 * Where a branch delivers (T-GEO-008, DC-003). City-wide is an explicit choice; with selected
 * areas only the ticked areas are served. The ticked areas are exclusions when city-wide. An
 * optional distance limit applies on top. A reason is kept in the audit log.
 */
function CoverageCard({
  storeId,
  storeName,
  cityId,
  onClose,
}: {
  storeId: string;
  storeName: string;
  cityId: string;
  onClose: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const getFn = useServerFn(getStoreCoverage);
  const setFn = useServerFn(setStoreCoverage);
  const areasFn = useServerFn(listAreas);
  const coverage = useQuery({
    queryKey: ['store-coverage', storeId],
    queryFn: () => getFn({ data: { storeId } }),
  });
  const areas = useQuery({
    queryKey: ['areas', cityId],
    queryFn: () => areasFn({ data: { cityId } }),
  });
  const [form, setForm] = useState<{
    mode: 'CITY_WIDE' | 'SELECTED_AREAS';
    areaIds: string[];
    km: string;
    reason: string;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (input: {
      mode: 'CITY_WIDE' | 'SELECTED_AREAS';
      areaIds: string[];
      maxDistanceMeters: number | null;
      reason: string;
    }) => setFn({ data: { storeId, ...input } }),
    onSuccess: (r) => {
      if (r.ok) {
        setSaved(true);
        setForm(null);
        void coverage.refetch();
      }
    },
  });

  const current = coverage.data?.ok ? coverage.data.coverage : null;
  const value =
    form ??
    (current && {
      mode: current.mode as 'CITY_WIDE' | 'SELECTED_AREAS',
      areaIds: current.mode === 'CITY_WIDE' ? current.excludedAreaIds : current.includedAreaIds,
      km: current.maxDistanceMeters === null ? '' : String(current.maxDistanceMeters / 1000),
      reason: '',
    });
  const cityAreas = areas.data?.ok ? areas.data.areas : [];
  const km = value ? typedNumber(value.km) : null;
  const meters = value && value.km.trim() !== '' && km !== null ? Math.round(km * 1000) : null;
  const kmInvalid =
    value !== null &&
    value.km.trim() !== '' &&
    (meters === null || meters < 100 || meters > 100000);

  return (
    <Card title={`${t.coverage.title}: ${storeName}`}>
      <div className="space-y-4 ws-body-sm" data-testid="coverage">
        {value && (
          <CoverageMap
            storeId={storeId}
            storeName={storeName}
            mode={value.mode}
            areaIds={value.areaIds}
            meters={kmInvalid ? null : meters}
          />
        )}
        {coverage.data && !coverage.data.ok && <Alert>{describe(coverage.data.error)}</Alert>}
        {current && !current.servesAnyone && <Alert>{t.coverage.servesNobody}</Alert>}
        {saved && <Notice>{t.coverage.saved}</Notice>}
        {value && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              setSaved(false);
              save.mutate({
                mode: value.mode,
                areaIds: value.areaIds,
                maxDistanceMeters: meters,
                reason: value.reason,
              });
            }}
          >
            <fieldset className="space-y-1">
              <legend className="font-medium">{t.coverage.mode}</legend>
              {(['SELECTED_AREAS', 'CITY_WIDE'] as const).map((mode) => (
                <label key={mode} className="ws-choice">
                  <input
                    type="radio"
                    name="coverage-mode"
                    checked={value.mode === mode}
                    onChange={() => setForm({ ...value, mode, areaIds: [] })}
                  />
                  {mode === 'CITY_WIDE' ? t.coverage.cityWide : t.coverage.selected}
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-1">
              <legend className="font-medium">
                {value.mode === 'CITY_WIDE' ? t.coverage.excludeAreas : t.coverage.includeAreas}
              </legend>
              {cityAreas.length === 0 && <p className="text-text-muted">{t.coverage.noAreas}</p>}
              {cityAreas.map((a) => (
                <label key={a.id} className="ws-choice">
                  <input
                    type="checkbox"
                    checked={value.areaIds.includes(a.id)}
                    onChange={(e) =>
                      setForm({
                        ...value,
                        areaIds: e.target.checked
                          ? [...value.areaIds, a.id]
                          : value.areaIds.filter((id) => id !== a.id),
                      })
                    }
                  />
                  <bdi>{a.name}</bdi>
                  {a.status !== 'ACTIVE' && (
                    <span className="ws-caption text-text-muted">({t.coverage.inactiveArea})</span>
                  )}
                </label>
              ))}
            </fieldset>
            <TextField
              label={t.coverage.maxKm}
              inputMode="decimal"
              dir="ltr"
              value={value.km}
              onChange={(e) => setForm({ ...value, km: e.target.value })}
            />
            {kmInvalid && <p className="text-danger">{t.coverage.kmInvalid}</p>}
            <TextField
              label={t.coverage.reason}
              value={value.reason}
              onChange={(e) => setForm({ ...value, reason: e.target.value })}
            />
            {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={
                  !hydrated ||
                  save.isPending ||
                  kmInvalid ||
                  value.reason.trim().length < 3 ||
                  (value.mode === 'SELECTED_AREAS' && value.areaIds.length === 0)
                }
              >
                {t.coverage.save}
              </Button>
              <Button type="button" variant="ghost" onClick={onClose}>
                {t.coverage.close}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}

/** The coverage as it is being chosen above the save button, so a mistake is seen before saving. */
function CoverageMap({
  storeId,
  storeName,
  mode,
  areaIds,
  meters,
}: {
  storeId: string;
  storeName: string;
  mode: 'CITY_WIDE' | 'SELECTED_AREAS';
  areaIds: string[];
  meters: number | null;
}) {
  const t = useT();
  const mapFn = useServerFn(storeCoverageMap);
  const map = useQuery({
    queryKey: ['store-coverage-map', storeId],
    queryFn: () => mapFn({ data: { storeId } }),
  });
  const saved = map.data?.ok ? map.data.value : null;
  const chosen = areaIds.join();
  const content = useMemo(() => {
    if (!saved) return null;
    const at: [number, number] = [saved.location.lng, saved.location.lat];
    const ticked = new Set(chosen.split(','));
    return {
      areas: saved.areas.map((a): MapArea => ({
        id: a.id,
        name: a.name,
        // Ticked areas are exclusions when the whole city is served.
        tone: a.active && ticked.has(a.id) === (mode === 'SELECTED_AREAS') ? 'served' : 'inactive',
        boundary: parseBoundary(a.boundaryJson),
      })),
      pins: [
        { id: storeId, shape: 'store', icon: 'shop', tone: 'store', at, label: storeName },
      ] satisfies MapPin[],
      reach: meters === null ? null : { at, radiusMeters: meters },
      cityId: saved.cityId,
    };
  }, [saved, chosen, mode, meters, storeId, storeName]);
  if (!content) return null;
  return <ConsoleMap label={t.liveMap.coverageMap(storeName)} {...content} />;
}
