import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { Alert, Button, describeFailure, TextField } from '../../components/ui';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  changePolicy,
  type JsonObject,
  policyCatalogue,
  type PolicyDefinition,
  type PolicyScopeView,
  policyHistory,
  policySubjects,
  policyView,
} from '../../server/policies.functions';

/**
 * Business policies (DC-001, ADR-0012): pick a scope (platform, market, city, branch, courier),
 * see for each policy what is inherited, this scope's own override and the effective value, and
 * change, remove or restore it with a reason. The API validates values and permissions and keeps
 * every revision; changes apply to new operations at once (DC-004).
 */
export const Route = createFileRoute('/_authed/policies')({
  validateSearch: z.object({
    scope: z.enum(['PLATFORM', 'MARKET', 'CITY', 'STORE', 'COURIER']).optional(),
    subjectId: z.uuid().optional(),
  }),
  // Navigation UX only: the API refuses every call without policies.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'policies.read')) throw redirect({ to: '/' });
  },
  component: PoliciesPage,
});

type Scope = 'PLATFORM' | 'MARKET' | 'CITY' | 'STORE' | 'COURIER';
type Definition = PolicyDefinition;
type View = PolicyScopeView;
type Field = Definition['fields'][number];
type Value = JsonObject;

const SCOPES: { scope: Scope; label: string }[] = [
  { scope: 'PLATFORM', label: 'Platform defaults' },
  { scope: 'MARKET', label: 'Market' },
  { scope: 'CITY', label: 'City' },
  { scope: 'STORE', label: 'Branch' },
  { scope: 'COURIER', label: 'Courier' },
];

const FAMILY: Record<string, string> = {
  dispatch: 'Dispatch',
  orders: 'Orders',
  customers: 'Customers',
  couriers: 'Couriers',
  merchants: 'Merchants',
};

const UNIT: Record<string, string> = {
  meters: 'm',
  seconds: 's',
  minutes: 'min',
  hours: 'h',
  days: 'days',
  count: '',
  minor_units: '',
};

const SOURCE: Record<string, string> = {
  PLATFORM: 'platform default',
  MARKET: 'market',
  CITY: 'city',
  STORE: 'branch',
  COURIER: 'courier',
};

const viewKey = (key: string, scope: Scope, subjectId?: string) => [
  'admin-policy',
  key,
  scope,
  subjectId ?? 'platform',
];

function PoliciesPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const scope: Scope = search.scope ?? 'PLATFORM';
  const subjectId = scope === 'PLATFORM' ? undefined : search.subjectId;
  const catalogueFn = useServerFn(policyCatalogue);
  const catalogue = useQuery({
    queryKey: ['admin-policy-catalogue'],
    queryFn: () => catalogueFn(),
  });
  const definitions = catalogue.data?.ok
    ? catalogue.data.value.filter((d) => d.scopes.includes(scope))
    : [];
  const families = [...new Set(definitions.map((d) => d.family))];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Policies</h1>
      <p className="text-sm text-slate-600">
        Operational and commercial settings. A more specific scope overrides a broader one (courier
        → branch → city → market → platform). Changes apply to new operations at once; orders,
        offers and deliveries already started keep the values they started with.
      </p>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Scope">
        {SCOPES.map((s) => (
          <button
            key={s.scope}
            type="button"
            role="tab"
            aria-selected={scope === s.scope}
            onClick={() => navigate({ search: { scope: s.scope } })}
            className={`rounded-full px-4 py-1.5 text-sm ${
              scope === s.scope ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 shadow-sm'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      {scope !== 'PLATFORM' && (
        <SubjectPicker
          scope={scope}
          subjectId={subjectId}
          onPick={(id) => navigate({ search: { scope, subjectId: id } })}
        />
      )}
      {catalogue.data && !catalogue.data.ok && (
        <Alert>{describeFailure(catalogue.data.error)}</Alert>
      )}
      {(scope === 'PLATFORM' || subjectId) &&
        families.map((family) => (
          <section key={family} className="space-y-3">
            <h2 className="text-lg font-semibold">{FAMILY[family] ?? family}</h2>
            {definitions
              .filter((d) => d.family === family)
              .map((d) => (
                <PolicyCard key={d.key} definition={d} scope={scope} subjectId={subjectId} />
              ))}
          </section>
        ))}
    </div>
  );
}

function SubjectPicker({
  scope,
  subjectId,
  onPick,
}: {
  scope: Scope;
  subjectId?: string;
  onPick: (id: string) => void;
}) {
  const subjectsFn = useServerFn(policySubjects);
  const subjects = useQuery({
    queryKey: ['admin-policy-subjects', scope],
    queryFn: () => subjectsFn({ data: { scope } }),
    enabled: scope !== 'COURIER',
  });
  const [courierId, setCourierId] = useState(subjectId ?? '');
  if (scope === 'COURIER') {
    return (
      <form
        className="flex items-end gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (z.uuid().safeParse(courierId.trim()).success) onPick(courierId.trim());
        }}
      >
        <div className="w-96">
          <TextField
            label="Courier ID"
            value={courierId}
            onChange={(e) => setCourierId(e.target.value)}
          />
        </div>
        <Button type="submit">Open</Button>
      </form>
    );
  }
  const list = subjects.data?.ok ? subjects.data.value : [];
  return (
    <div className="max-w-xl text-sm">
      <label htmlFor="policy-subject" className="mb-1 block font-medium text-slate-700">
        {scope === 'MARKET' ? 'Market' : scope === 'CITY' ? 'City' : 'Branch'}
      </label>
      <select
        id="policy-subject"
        value={subjectId ?? ''}
        onChange={(e) => e.target.value && onPick(e.target.value)}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
        <option value="">Choose…</option>
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      {subjects.data && !subjects.data.ok && <Alert>{describeFailure(subjects.data.error)}</Alert>}
    </div>
  );
}

/** One field's value, with its unit. */
function show(field: Field, value: unknown, view: View): string {
  if (value === undefined || value === null) return '—';
  if (field.kind === 'int_list') {
    return `${(value as number[]).map((v) => v.toLocaleString('en')).join(' → ')} ${UNIT[field.unit]}`;
  }
  if (field.kind === 'money') {
    const m = value as { amountMinor: string; currency: string };
    return `${formatMinor(m.amountMinor, view.currencyExponent ?? 0)} ${m.currency}`;
  }
  return `${(value as number).toLocaleString('en')} ${UNIT[field.unit]}`.trim();
}

function ValueList({
  definition,
  value,
  view,
  testId,
}: {
  definition: Definition;
  value: Value | null;
  view: View;
  testId: string;
}) {
  if (!value)
    return (
      <p className="text-sm text-slate-500" data-testid={testId}>
        Not set
      </p>
    );
  return (
    <dl
      className="grid grid-cols-[minmax(10rem,auto)_1fr] gap-x-4 gap-y-1 text-sm"
      data-testid={testId}
    >
      {definition.fields.map((f) => (
        <div key={f.name} className="contents">
          <dt className="text-slate-500">{f.label}</dt>
          <dd className="font-medium">{show(f, value[f.name], view)}</dd>
        </div>
      ))}
    </dl>
  );
}

function PolicyCard({
  definition,
  scope,
  subjectId,
}: {
  definition: Definition;
  scope: Scope;
  subjectId?: string;
}) {
  const viewFn = useServerFn(policyView);
  const view = useQuery({
    queryKey: viewKey(definition.key, scope, subjectId),
    queryFn: () => viewFn({ data: { key: definition.key, scope, subjectId } }),
    staleTime: 0,
  });
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const v = view.data?.ok ? view.data.value : null;

  return (
    <article
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
      data-testid={`policy-${definition.key}`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{definition.title}</h3>
          <p className="text-sm text-slate-600">{definition.description}</p>
        </div>
        {v?.override && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
            Set here
          </span>
        )}
      </div>
      {view.data && !view.data.ok && <Alert>{describeFailure(view.data.error)}</Alert>}
      {v && (
        <>
          <ValueList
            definition={definition}
            value={v.effective as Value | null}
            view={v}
            testId="policy-effective"
          />
          <p className="text-xs text-slate-500" data-testid="policy-source">
            {v.override
              ? `Set at this ${SOURCE[scope]} (revision ${v.revision}).`
              : v.inherited.value
                ? `Inherited from the ${v.inherited.scope ? SOURCE[v.inherited.scope] : 'built-in default'}.`
                : 'Not configured.'}{' '}
            {definition.appliesTo}
          </p>
          <div className="flex flex-wrap gap-2">
            {v.canEdit ? (
              <Button variant="ghost" onClick={() => setEditing((e) => !e)}>
                {editing ? 'Cancel' : v.override ? 'Change' : 'Override here'}
              </Button>
            ) : (
              <span className="text-xs text-slate-500">
                Read only (
                {definition.permission === 'policies.finance.manage' ? 'Finance' : 'Operations'} can
                change it).
              </span>
            )}
            <Button variant="ghost" onClick={() => setShowHistory((h) => !h)}>
              {showHistory ? 'Hide history' : 'History'}
            </Button>
          </div>
          {editing && (
            <PolicyForm
              definition={definition}
              view={v}
              scope={scope}
              subjectId={subjectId}
              onDone={() => setEditing(false)}
            />
          )}
          {showHistory && (
            <PolicyHistory definition={definition} view={v} scope={scope} subjectId={subjectId} />
          )}
        </>
      )}
    </article>
  );
}

function initialText(field: Field, value: unknown, exponent: number): string {
  if (value === undefined || value === null) return '';
  if (field.kind === 'int_list') return (value as number[]).join(', ');
  if (field.kind === 'money') {
    return formatMinor((value as { amountMinor: string }).amountMinor, exponent).replace(/,/g, '');
  }
  return String(value);
}

/** Builds the policy value from the form, or an error message for the first bad field. */
function buildValue(
  definition: Definition,
  text: Record<string, string>,
  view: View,
): { value: Value } | { error: string } {
  const value: Value = {};
  for (const f of definition.fields) {
    const raw = (text[f.name] ?? '').trim();
    if (f.kind === 'int') {
      if (!/^\d+$/.test(raw)) return { error: `${f.label}: enter a whole number.` };
      value[f.name] = Number(raw);
    } else if (f.kind === 'int_list') {
      const parts = raw.split(/[,\s]+/).filter(Boolean);
      if (parts.length === 0 || parts.some((p) => !/^\d+$/.test(p))) {
        return { error: `${f.label}: enter whole numbers separated by commas.` };
      }
      value[f.name] = parts.map(Number);
    } else {
      const minor = toMinor(raw, view.currencyExponent ?? 0);
      if (minor === null || !view.currency) return { error: `${f.label}: enter an amount.` };
      value[f.name] = { amountMinor: minor, currency: view.currency };
    }
  }
  return { value };
}

function PolicyForm({
  definition,
  view,
  scope,
  subjectId,
  onDone,
}: {
  definition: Definition;
  view: View;
  scope: Scope;
  subjectId?: string;
  onDone: () => void;
}) {
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const changeFn = useServerFn(changePolicy);
  const start = (view.effective ?? {}) as Value;
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      definition.fields.map((f) => [
        f.name,
        initialText(f, start[f.name], view.currencyExponent ?? 0),
      ]),
    ),
  );
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (value: Value | null) =>
      changeFn({
        data: {
          key: definition.key,
          scope,
          subjectId,
          value,
          reason,
          expectedRevision: view.revision,
        },
      }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', definition.key] });
      if (result.ok) onDone();
    },
  });

  return (
    <form
      className="space-y-3 rounded-lg bg-slate-50 p-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const built = buildValue(definition, text, view);
        if ('error' in built) return setProblem(built.error);
        setProblem(null);
        save.mutate(built.value);
      }}
    >
      <div className="grid gap-3 md:grid-cols-2">
        {definition.fields.map((f) => (
          <TextField
            key={f.name}
            label={`${f.label}${
              f.kind === 'money'
                ? ` (${view.currency ?? ''})`
                : UNIT[f.unit]
                  ? ` (${UNIT[f.unit]})`
                  : ''
            }`}
            inputMode={f.kind === 'int' ? 'numeric' : undefined}
            value={text[f.name] ?? ''}
            onChange={(e) => setText((t) => ({ ...t, [f.name]: e.target.value }))}
          />
        ))}
      </div>
      <TextField
        label="Reason for the change (kept in the history)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {problem && <Alert>{problem}</Alert>}
      {save.data && !save.data.ok && <Alert>{describeFailure(save.data.error)}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!hydrated || save.isPending || reason.trim().length < 3}>
          Save
        </Button>
        {view.override && (
          <Button
            type="button"
            variant="danger"
            disabled={!hydrated || save.isPending || reason.trim().length < 3}
            onClick={() => save.mutate(null)}
          >
            Remove override
          </Button>
        )}
      </div>
    </form>
  );
}

function PolicyHistory({
  definition,
  view,
  scope,
  subjectId,
}: {
  definition: Definition;
  view: View;
  scope: Scope;
  subjectId?: string;
}) {
  const historyFn = useServerFn(policyHistory);
  const changeFn = useServerFn(changePolicy);
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const history = useQuery({
    queryKey: [...viewKey(definition.key, scope, subjectId), 'history', view.revision],
    queryFn: () => historyFn({ data: { key: definition.key, scope, subjectId } }),
  });
  const restore = useMutation({
    mutationFn: (input: { value: Value | null; revision: number }) =>
      changeFn({
        data: {
          key: definition.key,
          scope,
          subjectId,
          value: input.value,
          reason: `Restore revision ${input.revision}`,
          expectedRevision: view.revision,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', definition.key] });
    },
  });
  const rows = history.data?.ok ? history.data.value : [];
  return (
    <div className="space-y-2" data-testid="policy-history">
      {rows.length === 0 && <p className="text-sm text-slate-500">No changes at this scope yet.</p>}
      {restore.data && !restore.data.ok && <Alert>{describeFailure(restore.data.error)}</Alert>}
      <ol className="space-y-2">
        {rows.map((r) => (
          <li key={r.revision} className="rounded-lg border border-slate-100 p-3 text-sm">
            <div className="mb-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">Revision {r.revision}</span>
              <span>{new Date(r.createdAt).toLocaleString()}</span>
              <span data-testid="revision-author">
                by {r.createdByName || (r.createdBy ? 'unknown' : 'initial setup')}
              </span>
              <span>“{r.reason}”</span>
              {view.canEdit && r.revision !== view.revision && (
                <Button
                  variant="ghost"
                  className="ml-auto"
                  disabled={!hydrated || restore.isPending}
                  onClick={() =>
                    restore.mutate({
                      value: (r.value as Value | null) ?? null,
                      revision: r.revision,
                    })
                  }
                >
                  Restore
                </Button>
              )}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <p className="mb-1 text-xs text-slate-500">New value</p>
                <ValueList
                  definition={definition}
                  value={r.value as Value | null}
                  view={view}
                  testId={`policy-revision-${r.revision}`}
                />
              </div>
              <div>
                <p className="mb-1 text-xs text-slate-500">Previous value</p>
                <ValueList
                  definition={definition}
                  value={r.previousValue as Value | null}
                  view={view}
                  testId={`policy-previous-${r.revision}`}
                />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
