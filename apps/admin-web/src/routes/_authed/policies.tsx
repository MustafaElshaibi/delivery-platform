import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Button, TextField } from '../../components/ui';
import { messagesFor, useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import type { Messages } from '../../i18n/messages.en';
import { policyTexts } from '../../i18n/policy-texts';
import { toAsciiDigits } from '../../lib/digits';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  cancelScheduledPolicy,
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
    scope: z
      .enum([
        'PLATFORM',
        'COUNTRY',
        'MARKET',
        'REGION',
        'CITY',
        'SERVICE_AREA',
        'MERCHANT',
        'STORE',
        'COURIER',
      ])
      .optional(),
    // A country's subject id is derived from its code, so it is not an RFC 4122 UUID.
    subjectId: z.guid().optional(),
  }),
  // Navigation UX only: the API refuses every call without policies.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'policies.read')) throw redirect({ to: '/' });
  },
  component: PoliciesPage,
});

const SCOPES = [
  'PLATFORM',
  'COUNTRY',
  'MARKET',
  'REGION',
  'CITY',
  'SERVICE_AREA',
  'MERCHANT',
  'STORE',
  'COURIER',
] as const;
type Scope = (typeof SCOPES)[number];
type Definition = PolicyDefinition;
type View = PolicyScopeView;
type Field = Definition['fields'][number];
type Value = JsonObject;

const viewKey = (key: string, scope: Scope, subjectId?: string) => [
  'admin-policy',
  key,
  scope,
  subjectId ?? 'platform',
];

/** The policy's texts in the reader's language (API texts as fallback). */
function usePolicyTexts(definition: Definition) {
  return policyTexts(useLocale(), definition);
}

function PoliciesPage() {
  const t = useT();
  const describe = useDescribeError();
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
    ? catalogue.data.value.filter((d) => d.scopes.includes(scope) && !d.editor)
    : [];
  const families = [...new Set(definitions.map((d) => d.family))];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.policies.title}</h1>
      <p className="text-sm text-slate-600">{t.policies.intro}</p>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label={t.policies.scopeTabs}>
        {SCOPES.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={scope === s}
            onClick={() => navigate({ search: { scope: s } })}
            className={`rounded-full px-4 py-1.5 text-sm ${
              scope === s ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 shadow-sm'
            }`}
          >
            {t.policies.scopes[s] ?? s}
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
      {catalogue.data && !catalogue.data.ok && <Alert>{describe(catalogue.data.error)}</Alert>}
      {(scope === 'PLATFORM' || subjectId) &&
        families.map((family) => (
          <section key={family} className="space-y-3">
            <h2 className="text-lg font-semibold">{t.policies.families[family] ?? family}</h2>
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
  const t = useT();
  const describe = useDescribeError();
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
            label={t.policies.courierId}
            dir="ltr"
            value={courierId}
            onChange={(e) => setCourierId(e.target.value)}
          />
        </div>
        <Button type="submit">{t.policies.open}</Button>
      </form>
    );
  }
  const list = subjects.data?.ok ? subjects.data.value : [];
  return (
    <div className="max-w-xl text-sm">
      <label htmlFor="policy-subject" className="mb-1 block font-medium text-slate-700">
        {t.policies.scopes[scope] ?? scope}
      </label>
      <select
        id="policy-subject"
        value={subjectId ?? ''}
        onChange={(e) => e.target.value && onPick(e.target.value)}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
        <option value="">{t.policies.choose}</option>
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      {subjects.data && !subjects.data.ok && <Alert>{describe(subjects.data.error)}</Alert>}
    </div>
  );
}

/** One field's value, with its unit. Numbers keep ASCII digits and "," grouping in both languages. */
function show(t: Messages, field: Field, value: unknown, view: View): string {
  if (value === undefined || value === null) return field.optional ? t.policies.noLimit : '—';
  const unit = t.policies.units[field.unit] ?? '';
  if (field.kind === 'bool') return value ? t.policies.on : t.policies.off;
  if (field.kind === 'choice') return t.policies.choices[value as string] ?? (value as string);
  if (field.kind === 'int_list') {
    return `${(value as number[]).map((v) => v.toLocaleString('en')).join(' → ')} ${unit}`;
  }
  if (field.kind === 'money') {
    const m = value as { amountMinor: string; currency: string };
    return `${formatMinor(m.amountMinor, view.currencyExponent ?? 0)} ${m.currency}`;
  }
  return `${(value as number).toLocaleString('en')} ${unit}`.trim();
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
  const t = useT();
  const texts = usePolicyTexts(definition);
  if (!value)
    return (
      <p className="text-sm text-slate-500" data-testid={testId}>
        {t.policies.notSet}
      </p>
    );
  return (
    <dl
      className="grid grid-cols-[minmax(10rem,auto)_1fr] gap-x-4 gap-y-1 text-sm"
      data-testid={testId}
    >
      {definition.fields.map((f) => (
        <div key={f.name} className="contents">
          <dt className="text-slate-500">{texts.fields[f.name]}</dt>
          <dd className="font-medium">
            <bdi dir="ltr">{show(t, f, value[f.name], view)}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Where the effective value comes from: built-in default, inherited value, own override. */
function Layers({ definition, view }: { definition: Definition; view: View }) {
  const t = useT();
  const layers = [
    { id: 'default', label: t.policies.layerDefault, value: definition.defaultValue },
    { id: 'inherited', label: t.policies.layerInherited, value: view.inherited.value },
    { id: 'override', label: t.policies.layerOverride, value: view.override },
  ];
  return (
    <details className="text-sm" data-testid="policy-layers">
      <summary className="cursor-pointer text-slate-600">{t.policies.compare}</summary>
      <div className="mt-2 grid gap-3 md:grid-cols-3">
        {layers.map((l) => (
          <div key={l.id}>
            <p className="mb-1 text-xs text-slate-500">{l.label}</p>
            <ValueList
              definition={definition}
              value={l.value as Value | null}
              view={view}
              testId={`policy-layer-${l.id}`}
            />
          </div>
        ))}
      </div>
    </details>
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
  const t = useT();
  const describe = useDescribeError();
  const texts = usePolicyTexts(definition);
  const viewFn = useServerFn(policyView);
  const view = useQuery({
    queryKey: viewKey(definition.key, scope, subjectId),
    queryFn: () => viewFn({ data: { key: definition.key, scope, subjectId } }),
    staleTime: 0,
  });
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const v = view.data?.ok ? view.data.value : null;
  const source = (s: string) => t.policies.source[s] ?? s;

  return (
    <article
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
      data-testid={`policy-${definition.key}`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{texts.title}</h3>
          <p className="text-sm text-slate-600">{texts.description}</p>
        </div>
        {v?.override && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
            {t.policies.setHere}
          </span>
        )}
      </div>
      {view.data && !view.data.ok && <Alert>{describe(view.data.error)}</Alert>}
      {v && (
        <>
          <ValueList
            definition={definition}
            value={v.effective as Value | null}
            view={v}
            testId="policy-effective"
          />
          {scope !== 'PLATFORM' && <Layers definition={definition} view={v} />}
          {v.upcoming.length > 0 && (
            <Upcoming definition={definition} view={v} scope={scope} subjectId={subjectId} />
          )}
          <p className="text-xs text-slate-500" data-testid="policy-source">
            {v.override
              ? t.policies.setAtThis(source(scope), v.revision)
              : v.inherited.value
                ? t.policies.inheritedFrom(
                    v.inherited.scope ? source(v.inherited.scope) : t.policies.builtInDefault,
                  )
                : t.policies.notConfigured}{' '}
            {texts.appliesTo}
          </p>
          <div className="flex flex-wrap gap-2">
            {v.canEdit ? (
              <Button variant="ghost" onClick={() => setEditing((e) => !e)}>
                {editing
                  ? t.common.cancel
                  : v.override
                    ? t.policies.change
                    : t.policies.overrideHere}
              </Button>
            ) : (
              <span className="text-xs text-slate-500">
                {t.policies.readOnly(
                  definition.permission === 'policies.finance.manage'
                    ? t.policies.finance
                    : definition.permission === 'retention.manage'
                      ? t.policies.superAdmin
                      : t.policies.operations,
                )}
              </span>
            )}
            <Button variant="ghost" onClick={() => setShowHistory((h) => !h)}>
              {showHistory ? t.policies.hideHistory : t.policies.history}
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

function useDateTime() {
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (value: string) => format.format(new Date(value));
}

/** Scheduled changes at this scope that have not taken effect yet (T-CONFIG-004). */
function Upcoming({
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
  const t = useT();
  const describe = useDescribeError();
  const dateTime = useDateTime();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const cancelFn = useServerFn(cancelScheduledPolicy);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const cancel = useMutation({
    mutationFn: (revision: number) =>
      cancelFn({
        data: {
          key: definition.key,
          scope,
          subjectId,
          revision,
          reason,
          expectedRevision: view.revision,
        },
      }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', definition.key] });
      if (result.ok) {
        setCancelling(null);
        setReason('');
      }
    },
  });
  return (
    <div className="space-y-2 rounded-lg bg-sky-50 p-3 text-sm" data-testid="policy-upcoming">
      <p className="font-semibold">{t.policies.upcoming}</p>
      {cancel.data && !cancel.data.ok && <Alert>{describe(cancel.data.error)}</Alert>}
      <ol className="space-y-2">
        {view.upcoming.map((u) => (
          <li key={u.revision} className="space-y-1">
            <p className="text-xs text-slate-600">
              {t.policies.from(dateTime(u.effectiveFrom))} ·{' '}
              {t.policies.by(u.createdByName || t.policies.unknown)} · “{u.reason}”
            </p>
            {u.value ? (
              <ValueList
                definition={definition}
                value={u.value}
                view={view}
                testId={`policy-upcoming-${u.revision}`}
              />
            ) : (
              <p>{t.policies.overrideEnds}</p>
            )}
            {view.canEdit && cancelling !== u.revision && (
              <Button variant="ghost" onClick={() => setCancelling(u.revision)}>
                {t.policies.cancelScheduled}
              </Button>
            )}
            {view.canEdit && cancelling === u.revision && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-80">
                  <TextField
                    label={t.policies.cancelReason}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <Button
                  variant="danger"
                  disabled={!hydrated || cancel.isPending || reason.trim().length < 3}
                  onClick={() => cancel.mutate(u.revision)}
                >
                  {t.policies.confirmCancel}
                </Button>
                <Button variant="ghost" onClick={() => setCancelling(null)}>
                  {t.policies.keepScheduled}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function initialText(field: Field, value: unknown, exponent: number): string {
  if (field.kind === 'bool') return value === true ? 'true' : 'false';
  if (value === undefined || value === null) return '';
  if (field.kind === 'int_list') return (value as number[]).join(', ');
  if (field.kind === 'money') {
    return formatMinor((value as { amountMinor: string }).amountMinor, exponent).replace(/,/g, '');
  }
  return String(value);
}

/** Builds the policy value from the form, or an error message for the first bad field. */
function buildValue(
  t: Messages,
  definition: Definition,
  labels: Record<string, string>,
  text: Record<string, string>,
  view: View,
): { value: Value } | { error: string } {
  const value: Value = {};
  for (const f of definition.fields) {
    const label = labels[f.name] ?? f.label;
    // Arabic keyboards: "٣٠٠٠، ٥٠٠٠" is read as "3000, 5000".
    const raw = toAsciiDigits(text[f.name] ?? '')
      .replace(/،/g, ',')
      .trim();
    if (f.optional && raw === '') continue;
    if (f.kind === 'bool') {
      value[f.name] = raw === 'true';
    } else if (f.kind === 'choice') {
      value[f.name] = text[f.name] ?? '';
    } else if (f.kind === 'int') {
      if (!/^\d+$/.test(raw)) return { error: t.policies.wholeNumber(label) };
      value[f.name] = Number(raw);
    } else if (f.kind === 'int_list') {
      const parts = raw.split(/[,\s]+/).filter(Boolean);
      if (parts.length === 0 || parts.some((p) => !/^\d+$/.test(p))) {
        return { error: t.policies.wholeNumbers(label) };
      }
      value[f.name] = parts.map(Number);
    } else {
      const minor = toMinor(raw, view.currencyExponent ?? 0);
      if (minor === null || !view.currency) return { error: t.policies.amount(label) };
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
  const t = useT();
  const describe = useDescribeError();
  const texts = usePolicyTexts(definition);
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
  // datetime-local: the reader's own clock, sent to the API as UTC.
  const [when, setWhen] = useState('');
  const effectiveFrom = when ? new Date(when).toISOString() : undefined;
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
          effectiveFrom,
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
        const built = buildValue(t, definition, texts.fields, text, view);
        if ('error' in built) return setProblem(built.error);
        setProblem(null);
        save.mutate(built.value);
      }}
    >
      {definition.fields.some((f) => f.optional) && (
        <p className="text-xs text-slate-500">{t.policies.optionalHint}</p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {definition.fields.map((f) => {
          const unit = t.policies.units[f.unit] ?? '';
          if (f.kind === 'bool') {
            return (
              <label key={f.name} className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={text[f.name] === 'true'}
                  onChange={(e) =>
                    setText((prev) => ({ ...prev, [f.name]: e.target.checked ? 'true' : 'false' }))
                  }
                />
                {texts.fields[f.name]}
              </label>
            );
          }
          if (f.kind === 'choice') {
            return (
              <label key={f.name} className="block text-sm">
                {texts.fields[f.name]}
                <select
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white p-2"
                  value={text[f.name] ?? ''}
                  onChange={(e) => setText((prev) => ({ ...prev, [f.name]: e.target.value }))}
                >
                  {(f.options ?? []).map((o) => (
                    <option key={o} value={o}>
                      {t.policies.choices[o] ?? o}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          return (
            <TextField
              key={f.name}
              label={`${texts.fields[f.name]}${
                f.kind === 'money' ? ` (${view.currency ?? ''})` : unit ? ` (${unit})` : ''
              }`}
              inputMode={f.kind === 'int' ? 'numeric' : undefined}
              dir="ltr"
              value={text[f.name] ?? ''}
              onChange={(e) => setText((prev) => ({ ...prev, [f.name]: e.target.value }))}
            />
          );
        })}
      </div>
      {definition.schedulable && (
        <div className="max-w-sm">
          <TextField
            type="datetime-local"
            label={t.policies.effectiveFrom}
            dir="ltr"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-500">{t.policies.effectiveHint}</p>
        </div>
      )}
      <TextField
        label={t.policies.changeReason}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {problem && <Alert>{problem}</Alert>}
      {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!hydrated || save.isPending || reason.trim().length < 3}>
          {effectiveFrom ? t.policies.schedule : t.common.save}
        </Button>
        {view.override && (
          <Button
            type="button"
            variant="danger"
            disabled={!hydrated || save.isPending || reason.trim().length < 3}
            onClick={() => save.mutate(null)}
          >
            {effectiveFrom ? t.policies.scheduleRemoval : t.policies.removeOverride}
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
  const t = useT();
  const describe = useDescribeError();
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
          // Kept in the history, which is shared by every reader: always in English.
          reason: messagesFor('en').policies.restoreReason(input.revision),
          expectedRevision: view.revision,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', definition.key] });
    },
  });
  const rows = history.data?.ok ? history.data.value : [];
  const dateTime = useDateTime();
  return (
    <div className="space-y-2" data-testid="policy-history">
      {rows.length === 0 && <p className="text-sm text-slate-500">{t.policies.noChanges}</p>}
      {restore.data && !restore.data.ok && <Alert>{describe(restore.data.error)}</Alert>}
      <ol className="space-y-2">
        {rows.map((r) => (
          <li key={r.revision} className="rounded-lg border border-slate-100 p-3 text-sm">
            <div className="mb-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">
                {t.policies.revision(r.revision)}
              </span>
              <span>{dateTime(r.createdAt)}</span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5">
                {t.policies.status[r.status]}
              </span>
              {r.effectiveFrom && <span>{t.policies.from(dateTime(r.effectiveFrom))}</span>}
              {r.cancelsRevision !== null && <span>{t.policies.cancels(r.cancelsRevision)}</span>}
              <span data-testid="revision-author">
                {t.policies.by(
                  r.createdByName || (r.createdBy ? t.policies.unknown : t.policies.initialSetup),
                )}
              </span>
              <span>“{r.reason}”</span>
              {view.canEdit && r.status === 'SUPERSEDED' && (
                <Button
                  variant="ghost"
                  className="ms-auto"
                  disabled={!hydrated || restore.isPending}
                  onClick={() =>
                    restore.mutate({
                      value: (r.value as Value | null) ?? null,
                      revision: r.revision,
                    })
                  }
                >
                  {t.policies.restore}
                </Button>
              )}
            </div>
            <div className="grid gap-3 md:grid-cols-2" hidden={r.status === 'CANCELLATION'}>
              <div>
                <p className="mb-1 text-xs text-slate-500">{t.policies.newValue}</p>
                <ValueList
                  definition={definition}
                  value={r.value as Value | null}
                  view={view}
                  testId={`policy-revision-${r.revision}`}
                />
              </div>
              <div>
                <p className="mb-1 text-xs text-slate-500">{t.policies.previousValue}</p>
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
