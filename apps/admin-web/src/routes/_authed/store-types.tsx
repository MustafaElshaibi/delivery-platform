import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CheckField,
  Loading,
  PageHead,
  SelectField,
  StatusTag,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { toAsciiDigits } from '../../lib/digits';
import { hasPermission } from '../../lib/permissions';
import { askStepUp } from '../../lib/step-up';
import { storeTypeName } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import {
  createStoreType,
  listStoreTypes,
  REQUIRABLE_DOCUMENTS,
  setStoreTypeLaterOrders,
  setStoreTypeMarket,
  STORE_TYPE_ICONS,
  type StoreType,
  updateStoreType,
} from '../../server/store-types.functions';

/**
 * Store types (D-068): what kinds of shop exist, how they behave and in which markets they are
 * offered. The API decides who may do what, regulated types included.
 */
export const Route = createFileRoute('/_authed/store-types')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'store_types.manage')) throw redirect({ to: '/' });
  },
  component: StoreTypesPage,
});

const KEY = ['admin-store-types'];

function StoreTypesPage() {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listStoreTypes);
  const types = useQuery({ queryKey: KEY, queryFn: () => listFn() });
  const [editing, setEditing] = useState<string | null>(null);
  if (types.isPending) return <Loading>{t.common.loading}</Loading>;
  if (types.isError || !types.data.ok) {
    return (
      <Alert>
        {types.data && !types.data.ok ? describe(types.data.error) : t.storeTypes.failed}
      </Alert>
    );
  }
  return (
    <div className="space-y-6">
      <PageHead title={t.storeTypes.title} />
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.storeTypes.intro}</p>
      {types.data.types.map((type) => (
        <TypeCard
          key={type.id}
          type={type}
          editing={editing === type.id}
          onEdit={() => setEditing(editing === type.id ? null : type.id)}
        />
      ))}
      <div data-testid="add-store-type">
        <Card title={t.storeTypes.addTitle}>
          <TypeForm />
        </Card>
      </div>
    </div>
  );
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: KEY });
}

function TypeCard({
  type,
  editing,
  onEdit,
}: {
  type: StoreType;
  editing: boolean;
  onEdit: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const refresh = useRefresh();
  const marketFn = useServerFn(setStoreTypeMarket);
  const [reason, setReason] = useState('');
  // Rendered on demand: there is one switch per market for every type.
  const [showMarkets, setShowMarkets] = useState(false);
  const toggle = useMutation({
    mutationFn: (input: { marketId: string; enabled: boolean }) =>
      marketFn({
        data: {
          storeTypeId: type.id,
          ...input,
          ...(reason.trim().length >= 3 ? { reason: reason.trim() } : {}),
        },
      }),
    onSuccess: async (result) => {
      askStepUp(result);
      if (result.ok) setReason('');
      await refresh();
    },
  });
  const laterFn = useServerFn(setStoreTypeLaterOrders);
  const later = useMutation({
    mutationFn: (input: { marketId: string; allowed: boolean }) =>
      laterFn({
        data: {
          storeTypeId: type.id,
          ...input,
          ...(reason.trim().length >= 3 ? { reason: reason.trim() } : {}),
        },
      }),
    onSuccess: async (result) => {
      askStepUp(result);
      if (result.ok) setReason('');
      await refresh();
    },
  });
  const flags = [
    type.asksMissingItems && t.storeTypes.asksMissingItems,
    type.sellsFood && t.storeTypes.sellsFood,
    type.hidesAddress && t.storeTypes.hidesAddress,
    type.regulated && t.storeTypes.regulated,
  ].filter(Boolean);
  return (
    <section data-testid={`store-type-${type.code}`} className="ws-card p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="ws-title-sm">
          <bdi>{storeTypeName(type, locale)}</bdi>
        </h2>
        <code dir="ltr" className="ws-caption text-text-muted">
          {type.code}
        </code>
        <span data-testid="type-status" data-status={type.status}>
          <StatusTag status={type.status}>
            {t.storeTypes.status[type.status as 'ACTIVE' | 'INACTIVE']}
          </StatusTag>
        </span>
        <span className="ws-body-sm text-text-muted">
          {t.storeTypes.branches(type.branchCount)}
        </span>
        <span className="ms-auto">
          <Button variant="ghost" disabled={!hydrated} onClick={onEdit}>
            {editing ? t.storeTypes.close : t.storeTypes.edit}
          </Button>
        </span>
      </div>
      {(flags.length > 0 || type.requiredDocuments.length > 0) && (
        <p className="mt-1 ws-body-sm text-text-muted">
          {[
            ...flags,
            ...type.requiredDocuments.map(
              (d) => t.documents.type[d as keyof typeof t.documents.type],
            ),
          ].join(' · ')}
        </p>
      )}
      <Button
        variant="ghost"
        aria-expanded={showMarkets}
        disabled={!hydrated}
        onClick={() => setShowMarkets(!showMarkets)}
      >
        {t.storeTypes.offeredCount(type.markets.filter((m) => m.enabled).length)}
      </Button>
      {showMarkets && (
        <fieldset className="mt-2 ws-body-sm">
          <legend className="mb-1 font-medium">{t.storeTypes.markets}</legend>
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            {type.markets.map((m) => (
              <li key={m.marketId} data-testid={`type-market-${m.code}`}>
                <CheckField
                  label={
                    <>
                      <bdi>{m.name}</bdi>{' '}
                      <span className="text-text-muted">
                        ({t.storeTypes.branches(m.branchCount)})
                      </span>
                    </>
                  }
                  checked={m.enabled}
                  disabled={!hydrated || toggle.isPending}
                  onChange={(e) =>
                    toggle.mutate({ marketId: m.marketId, enabled: e.target.checked })
                  }
                />
              </li>
            ))}
          </ul>
          {/* D-102: a second permission, only where the type is offered (or still allows it). */}
          {type.markets.some((m) => m.enabled || m.laterOrdersAllowed) && (
            <fieldset className="mt-3" data-testid="type-later-orders">
              <legend className="mb-1 font-medium">{t.later.allowType}</legend>
              <ul className="flex flex-wrap gap-x-6 gap-y-1">
                {type.markets
                  .filter((m) => m.enabled || m.laterOrdersAllowed)
                  .map((m) => (
                    <li key={m.marketId} data-testid={`type-later-${m.code}`}>
                      <CheckField
                        label={<bdi>{m.name}</bdi>}
                        aria-label={t.later.allowTypeIn(m.name)}
                        checked={m.laterOrdersAllowed}
                        disabled={!hydrated || later.isPending}
                        onChange={(e) =>
                          later.mutate({ marketId: m.marketId, allowed: e.target.checked })
                        }
                      />
                    </li>
                  ))}
              </ul>
            </fieldset>
          )}
          {type.regulated && (
            <div className="mt-2 max-w-md">
              <TextField
                label={t.storeTypes.approvalReason}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          )}
        </fieldset>
      )}
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {later.data && !later.data.ok && <Alert>{describe(later.data.error)}</Alert>}
      {editing && (
        <div className="mt-4 border-t border-border pt-4">
          <TypeForm key={type.version} type={type} />
        </div>
      )}
    </section>
  );
}

/** Adds a type, or edits one when `type` is given (its code never changes). */
function TypeForm({ type }: { type?: StoreType }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const refresh = useRefresh();
  const createFn = useServerFn(createStoreType);
  const updateFn = useServerFn(updateStoreType);
  const initial = {
    code: type?.code ?? '',
    name: type?.name ?? '',
    nameAr: type?.nameAr ?? '',
    icon: (type?.icon ?? 'other') as (typeof STORE_TYPE_ICONS)[number],
    sortOrder: String(type?.sortOrder ?? 100),
    status: (type?.status ?? 'ACTIVE') as 'ACTIVE' | 'INACTIVE',
    defaultInventoryMode: (type?.defaultInventoryMode ?? 'AVAILABILITY_ONLY') as
      'AVAILABILITY_ONLY' | 'TRACKED',
    asksMissingItems: type?.asksMissingItems ?? false,
    sellsFood: type?.sellsFood ?? true,
    hidesAddress: type?.hidesAddress ?? false,
    regulated: type?.regulated ?? false,
    requiredDocuments: (type?.requiredDocuments ?? []) as (typeof REQUIRABLE_DOCUMENTS)[number][],
    reason: '',
  };
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (sortOrder: number) => {
      const { code, reason, sortOrder: _typed, ...rest } = form;
      const fields = { ...rest, sortOrder };
      return type
        ? updateFn({
            data: {
              ...fields,
              storeTypeId: type.id,
              expectedVersion: type.version,
              ...(reason.trim().length >= 3 ? { reason: reason.trim() } : {}),
            },
          })
        : createFn({ data: { ...fields, code } });
    },
    onSuccess: async (result) => {
      askStepUp(result);
      if (!result.ok) return;
      if (!type) setForm(initial);
      await refresh();
    },
  });
  const check = (
    key: 'asksMissingItems' | 'sellsFood' | 'hidesAddress' | 'regulated',
    text: string,
  ) => (
    <CheckField
      label={text}
      checked={form[key]}
      onChange={(e) => setForm({ ...form, [key]: e.target.checked })}
    />
  );
  return (
    <form
      noValidate
      className="grid gap-3 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        const sortOrder = Number(toAsciiDigits(form.sortOrder.trim()));
        if (!type && !/^[A-Z][A-Z0-9_]{1,31}$/.test(form.code)) {
          return setProblem(t.storeTypes.badCode);
        }
        if (!form.name.trim() || !form.nameAr.trim()) return setProblem(t.storeTypes.namesNeeded);
        if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
          return setProblem(t.storeTypes.badOrder);
        }
        setProblem(null);
        save.mutate(sortOrder);
      }}
    >
      {!type && (
        <TextField
          label={t.storeTypes.code}
          dir="ltr"
          value={form.code}
          onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
        />
      )}
      <TextField
        label={t.storeTypes.name}
        value={form.name}
        onChange={(e) => setForm({ ...form, name: e.target.value })}
      />
      <TextField
        label={t.storeTypes.nameAr}
        dir="rtl"
        value={form.nameAr}
        onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
      />
      <SelectField
        label={t.storeTypes.icon}
        value={form.icon}
        onChange={(e) => setForm({ ...form, icon: e.target.value as typeof form.icon })}
      >
        {STORE_TYPE_ICONS.map((icon) => (
          <option key={icon} value={icon}>
            {t.storeTypes.icons[icon]}
          </option>
        ))}
      </SelectField>
      <TextField
        label={t.storeTypes.sortOrder}
        inputMode="numeric"
        dir="ltr"
        value={form.sortOrder}
        onChange={(e) => setForm({ ...form, sortOrder: e.target.value })}
      />
      <SelectField
        label={t.storeTypes.defaultStock}
        value={form.defaultInventoryMode}
        onChange={(e) =>
          setForm({
            ...form,
            defaultInventoryMode: e.target.value as typeof form.defaultInventoryMode,
          })
        }
      >
        <option value="AVAILABILITY_ONLY">{t.storeTypes.availabilityOnly}</option>
        <option value="TRACKED">{t.storeTypes.tracked}</option>
      </SelectField>
      <SelectField
        label={t.common.status}
        value={form.status}
        onChange={(e) => setForm({ ...form, status: e.target.value as typeof form.status })}
      >
        <option value="ACTIVE">{t.storeTypes.status.ACTIVE}</option>
        <option value="INACTIVE">{t.storeTypes.status.INACTIVE}</option>
      </SelectField>
      <div className="space-y-1">
        {check('asksMissingItems', t.storeTypes.asksMissingItems)}
        {check('sellsFood', t.storeTypes.sellsFood)}
        {check('hidesAddress', t.storeTypes.hidesAddress)}
        {check('regulated', t.storeTypes.regulated)}
      </div>
      <fieldset className="ws-body-sm md:col-span-2">
        <legend className="mb-1 font-medium">{t.storeTypes.requiredDocuments}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {REQUIRABLE_DOCUMENTS.map((d) => (
            <CheckField
              key={d}
              label={t.documents.type[d]}
              checked={form.requiredDocuments.includes(d)}
              onChange={(e) =>
                setForm({
                  ...form,
                  requiredDocuments: e.target.checked
                    ? [...form.requiredDocuments, d]
                    : form.requiredDocuments.filter((x) => x !== d),
                })
              }
            />
          ))}
        </div>
      </fieldset>
      {type && (
        <div className="md:col-span-2">
          <TextField
            label={t.storeTypes.changeReason}
            value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
          />
        </div>
      )}
      <div className="md:col-span-2">
        <Button type="submit" disabled={!hydrated || save.isPending}>
          {type ? t.storeTypes.save : t.storeTypes.add}
        </Button>
      </div>
      {problem && (
        <div className="md:col-span-2">
          <Alert>{problem}</Alert>
        </div>
      )}
      {save.data && !save.data.ok && (
        <div className="md:col-span-2">
          <Alert>{describe(save.data.error)}</Alert>
        </div>
      )}
    </form>
  );
}
