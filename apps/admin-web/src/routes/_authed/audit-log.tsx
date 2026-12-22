import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { LoadMore } from '../../components/directory';
import { IdRef } from '../../components/party-ref';
import { useFormatTime } from '../../components/support';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { type AuditEntry, listAuditLog } from '../../server/audit.functions';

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

const FIELDS = ['actorId', 'action', 'resourceType', 'resourceId', 'requestId'] as const;
type Field = (typeof FIELDS)[number] | 'from' | 'to';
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
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [filters, setFilters] = useState<Partial<Draft>>({});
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

  const labels: Record<(typeof FIELDS)[number], string> = {
    actorId: a.actor,
    action: a.action,
    resourceType: a.resourceType,
    resourceId: a.resourceId,
    requestId: a.requestId,
  };
  const field = (name: Field, label: string, type = 'text') => (
    <TextField
      label={label}
      type={type}
      dir="ltr"
      value={draft[name]}
      onChange={(e) => setDraft((d) => ({ ...d, [name]: e.target.value }))}
      data-testid={`audit-${name}`}
    />
  );

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{a.title}</h1>
      <Card>
        <p className="mb-4 text-sm text-slate-500">{a.intro}</p>
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const actor = draft.actorId.trim();
            const action = draft.action.trim();
            if (actor && !UUID.test(actor)) return setProblem(a.badActor);
            if (action && !/^[A-Za-z0-9_.-]{1,100}$/.test(action)) return setProblem(a.badAction);
            setProblem(null);
            setFilters(filtersOf(draft));
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {FIELDS.map((name) => (
              <div key={name}>{field(name, labels[name])}</div>
            ))}
            <div />
            {field('from', a.from, 'datetime-local')}
            {field('to', a.to, 'datetime-local')}
          </div>
          <p className="text-xs text-slate-500">{a.actionHint}</p>
          {problem && <Alert>{problem}</Alert>}
          <div className="flex gap-3">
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
          <p className="mb-3 text-sm text-slate-500" data-testid="audit-since">
            {a.since(formatTime(since))}
          </p>
        )}
        {log.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {!log.isPending && !failed && rows.length === 0 && (
          <p className="text-sm text-slate-500" data-testid="no-audit">
            {a.none}
          </p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="audit-entries">
              <thead className="text-slate-500">
                <tr>
                  <th className="py-2 text-start font-medium">{a.time}</th>
                  <th className="py-2 text-start font-medium">{a.who}</th>
                  <th className="py-2 text-start font-medium">{a.action}</th>
                  <th className="py-2 text-start font-medium">{a.resource}</th>
                  <th className="py-2 text-start font-medium">{a.requestId}</th>
                  <th className="py-2 text-start font-medium">{a.details}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 align-top">
                {rows.map((entry) => (
                  <tr key={entry.id} data-action={entry.action}>
                    <td className="py-2 text-slate-600">{formatTime(entry.occurredAt)}</td>
                    <td className="py-2">
                      {entry.actorType === 'SYSTEM' ? (
                        a.system
                      ) : (
                        <>
                          <bdi className="block">{entry.actorName ?? '—'}</bdi>
                          {entry.actorId && <IdRef id={entry.actorId} />}
                        </>
                      )}
                    </td>
                    <td className="py-2 font-mono text-xs" dir="ltr">
                      {entry.action}
                    </td>
                    <td className="py-2">
                      <bdi dir="ltr" className="block text-xs text-slate-500">
                        {entry.resourceType}
                      </bdi>
                      <AnyId value={entry.resourceId} />
                    </td>
                    <td className="py-2">
                      <AnyId value={entry.requestId} />
                    </td>
                    <td className="py-2">
                      {entry.metadata ? (
                        <details>
                          <summary className="cursor-pointer underline">{a.details}</summary>
                          <pre
                            dir="ltr"
                            className="mt-1 max-w-sm overflow-x-auto rounded bg-slate-50 p-2 text-xs"
                          >
                            {entry.metadata}
                          </pre>
                        </details>
                      ) : (
                        <span className="text-slate-400">{a.noDetails}</span>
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
  if (!value) return <span className="text-slate-400">—</span>;
  if (UUID.test(value)) return <IdRef id={value} />;
  return (
    <bdi dir="ltr" className="font-mono text-xs break-all">
      {value}
    </bdi>
  );
}
