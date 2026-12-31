import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useKeptState } from '../../components/kept-state';
import { LoadMore } from '../../components/directory';
import { IdRef } from '../../components/party-ref';
import { useFormatTime } from '../../components/support';
import { Alert, Button, Card, Loading, TextField } from '../../components/ui';
import { AccountField, ListField } from '../../components/choices';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { type AuditEntry, auditTerms, listAuditLog } from '../../server/audit.functions';

/**
 * The audit trail (T-WEB-009): read-only. Nothing on this page, and nothing in the API, edits or
 * deletes an entry. Without a start date the API returns the last 7 days (or everything about
 * one resource or request), and the page says which window it shows.
 */
export const Route = createFileRoute('/_authed/audit-log')({
  // Navigation UX only: the API refuses every call without audit.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'audit.read')) throw redirect({ to: '/' });
  },
  component: AuditLogPage,
});

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Field = 'actorId' | 'action' | 'resourceType' | 'resourceId' | 'requestId' | 'from' | 'to';
type Draft = Record<Field, string>;

const EMPTY: Draft = {
  actorId: '',
  action: '',
  resourceType: '',
  resourceId: '',
  requestId: '',
  from: '',
  to: '',
};

/** The lists hold what the latest entries use; an older word can still be typed. */
const ownWords = (typed: string) => ({ id: typed, name: typed });

/** The filters as the API takes them: empty ones left out, local times as instants. */
function filtersOf(draft: Draft): Partial<Draft> {
  const entries = Object.entries(draft).flatMap(([key, raw]) => {
    const value = raw.trim();
    if (!value) return [];
    return [[key, key === 'from' || key === 'to' ? new Date(value).toISOString() : value]];
  });
  return Object.fromEntries(entries) as Partial<Draft>;
}

function AuditLogPage() {
  const t = useT();
  const a = t.auditLog;
  const describe = useDescribeError();
  const formatTime = useFormatTime();
  const listFn = useServerFn(listAuditLog);
  const termsFn = useServerFn(auditTerms);
  const [draft, setDraft] = useKeptState<Draft>('draft', EMPTY);
  const [filters, setFilters] = useKeptState<Partial<Draft>>('filters', {});
  const [problem, setProblem] = useState<string | null>(null);

  const log = useInfiniteQuery({
    queryKey: ['admin-audit', filters],
    queryFn: ({ pageParam }) =>
      listFn({ data: { ...filters, ...(pageParam ? { cursor: pageParam } : {}) } }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
  });
  const failed = log.data?.pages.find((p) => !p.ok);
  const rows: AuditEntry[] = (log.data?.pages ?? []).flatMap((p) => (p.ok ? p.value.items : []));
  const first = log.data?.pages[0];
  const since = first?.ok ? first.value.from : null;

  const terms = useQuery({ queryKey: ['admin-audit-terms'], queryFn: () => termsFn() });
  const words = terms.data?.ok ? terms.data.value : null;
  const groups = [...new Set((words?.actions ?? []).map((x) => x.slice(0, x.indexOf('.') + 1)))];
  const actions = [
    ...groups.filter(Boolean).map((id) => ({ id, name: `${id}*`, detail: a.wholeGroup })),
    ...(words?.actions ?? []).map((id) => ({ id, name: id })),
  ].sort((x, y) => (x.id < y.id ? -1 : 1));
  const set = (name: Field, value: string | undefined) =>
    setDraft((d) => ({ ...d, [name]: value ?? '' }));
  const field = (name: Field, label: string, type = 'text') => (
    <TextField
      label={label}
      type={type}
      dir="ltr"
      value={draft[name]}
      onChange={(e) => set(name, e.target.value)}
      data-testid={`audit-${name}`}
    />
  );

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{a.title}</h1>
      <Card>
        <p className="mb-4 ws-body-sm text-text-muted">{a.intro}</p>
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const action = draft.action.trim();
            if (action && !/^[A-Za-z0-9_.-]{1,100}$/.test(action)) return setProblem(a.badAction);
            setProblem(null);
            setFilters(filtersOf(draft));
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <AccountField
              label={a.actor}
              empty={t.choices.all}
              data-testid="audit-actorId"
              value={draft.actorId || undefined}
              onChange={(id) => set('actorId', id)}
            />
            <ListField
              label={a.action}
              options={actions}
              own={ownWords}
              empty={t.choices.all}
              data-testid="audit-action"
              value={draft.action || undefined}
              onChange={(id) => set('action', id)}
            />
            <ListField
              label={a.resourceType}
              options={(words?.resourceTypes ?? []).map((id) => ({ id, name: id }))}
              own={ownWords}
              empty={t.choices.all}
              data-testid="audit-resourceType"
              value={draft.resourceType || undefined}
              onChange={(id) => set('resourceType', id)}
            />
            {field('resourceId', a.resourceId)}
            {field('requestId', a.requestId)}
            <div />
            {field('from', a.from, 'datetime-local')}
            {field('to', a.to, 'datetime-local')}
          </div>
          <p className="ws-caption text-text-muted">{a.actionHint}</p>
          {problem && <Alert>{problem}</Alert>}
          <div className="flex flex-wrap gap-3">
            <Button type="submit">{a.search}</Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(EMPTY);
                setProblem(null);
                setFilters({});
              }}
            >
              {a.clear}
            </Button>
          </div>
        </form>
      </Card>
      <Card>
        {since && (
          <p className="mb-3 ws-body-sm text-text-muted" data-testid="audit-since">
            {a.since(formatTime(since))}
          </p>
        )}
        {log.isPending && <Loading shape="table">{t.common.loading}</Loading>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {log.data && !failed && rows.length === 0 && (
          <p className="ws-body-sm text-text-muted" data-testid="no-audit">
            {a.none}
          </p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="audit-entries">
              <thead>
                <tr>
                  <th>{a.time}</th>
                  <th>{a.who}</th>
                  <th>{a.action}</th>
                  <th>{a.resource}</th>
                  <th>{a.requestId}</th>
                  <th>{a.details}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => (
                  <tr key={entry.id} data-action={entry.action}>
                    <td className="text-text-muted">{formatTime(entry.occurredAt)}</td>
                    <td>
                      {entry.actorType === 'SYSTEM' ? (
                        a.system
                      ) : (
                        <>
                          <bdi className="block">{entry.actorName ?? '—'}</bdi>
                          {entry.actorId && <IdRef id={entry.actorId} />}
                        </>
                      )}
                    </td>
                    <td className="font-mono ws-caption" dir="ltr">
                      {entry.action}
                    </td>
                    <td>
                      <bdi dir="ltr" className="ws-field__hint">
                        {entry.resourceType}
                      </bdi>
                      <AnyId value={entry.resourceId} />
                    </td>
                    <td>
                      <AnyId value={entry.requestId} />
                    </td>
                    <td>
                      {entry.metadata ? (
                        <details>
                          <summary className="link cursor-pointer">{a.details}</summary>
                          <pre
                            dir="ltr"
                            className="mt-1 max-w-sm overflow-x-auto rounded-sm bg-surface-sunken p-2 ws-caption"
                          >
                            {entry.metadata}
                          </pre>
                        </details>
                      ) : (
                        <span className="text-text-muted">{a.noDetails}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4">
          <LoadMore
            show={log.hasNextPage}
            busy={log.isFetchingNextPage}
            onClick={() => void log.fetchNextPage()}
          />
        </div>
      </Card>
    </div>
  );
}

/** A record id shortened with a copy button; other keys (a policy key) as they are. */
function AnyId({ value }: { value: string | null }) {
  if (!value) return <span className="text-text-muted">—</span>;
  if (UUID.test(value)) return <IdRef id={value} />;
  return (
    <bdi dir="ltr" className="font-mono ws-caption break-all">
      {value}
    </bdi>
  );
}
