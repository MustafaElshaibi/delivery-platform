import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Filter, LoadMore } from '../../components/directory';
import { TicketPriorityBadge, TicketStatusBadge, useFormatTime } from '../../components/support';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { toAsciiDigits } from '../../lib/digits';
import { hasPermission } from '../../lib/permissions';
import {
  listTickets,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  type SupportTicketRow,
} from '../../server/support.functions';

/** The support queue (T-WEB-009): filters, "assigned to me" and two documented sort orders. */
export const Route = createFileRoute('/_authed/support/')({
  // Navigation UX only: the API refuses every call without support.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'support.read')) throw redirect({ to: '/' });
  },
  component: SupportPage,
});

interface Filters {
  status: string;
  category: string;
  priority: string;
  assignee: string;
  number: string;
  sort: 'newest' | 'queue';
}

const EMPTY: Filters = {
  status: '',
  category: '',
  priority: '',
  assignee: '',
  number: '',
  sort: 'newest',
};

function SupportPage() {
  const t = useT();
  const s = t.support;
  const describe = useDescribeError();
  const formatTime = useFormatTime();
  const listFn = useServerFn(listTickets);
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [draft, setDraft] = useState('');
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));

  const tickets = useInfiniteQuery({
    queryKey: ['admin-tickets', filters],
    queryFn: ({ pageParam }) =>
      listFn({
        data: {
          ...(filters.status ? { status: filters.status as 'OPEN' } : {}),
          ...(filters.category ? { category: filters.category as 'ORDER' } : {}),
          ...(filters.priority ? { priority: filters.priority as 'LOW' } : {}),
          ...(filters.assignee ? { assignee: filters.assignee as 'me' } : {}),
          ...(filters.number ? { number: filters.number } : {}),
          sort: filters.sort,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
  });
  const failed = tickets.data?.pages.find((p) => !p.ok);
  const rows: SupportTicketRow[] = (tickets.data?.pages ?? []).flatMap((p) =>
    p.ok ? p.value.items : [],
  );
  const options = (values: readonly string[], labels: Record<string, string>) =>
    values.map((value) => ({ value, label: labels[value] ?? value }));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{s.title}</h1>
      <Card>
        <p className="mb-4 text-sm text-slate-500">{s.intro}</p>
        <form
          className="grid items-end gap-3 sm:grid-cols-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const number = toAsciiDigits(draft).trim();
            set({ number: /^[1-9][0-9]{0,15}$/.test(number) ? number : '' });
          }}
        >
          <Filter
            label={s.statusFilter}
            value={filters.status}
            onChange={(status) => set({ status })}
            options={options(TICKET_STATUSES, s.status)}
          />
          <Filter
            label={s.categoryFilter}
            value={filters.category}
            onChange={(category) => set({ category })}
            options={options(TICKET_CATEGORIES, s.category)}
          />
          <Filter
            label={s.priorityFilter}
            value={filters.priority}
            onChange={(priority) => set({ priority })}
            options={options(TICKET_PRIORITIES, s.priority)}
          />
          <Filter
            label={s.assigneeFilter}
            value={filters.assignee}
            onChange={(assignee) => set({ assignee })}
            options={[
              { value: 'me', label: s.assignee.me },
              { value: 'none', label: s.assignee.none },
            ]}
          />
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{s.sortLabel}</span>
            <select
              className="w-full rounded-md border border-slate-300 px-3 py-2"
              value={filters.sort}
              onChange={(e) => set({ sort: e.target.value as Filters['sort'] })}
              data-testid="ticket-sort"
            >
              <option value="newest">{s.sort.newest}</option>
              <option value="queue">{s.sort.queue}</option>
            </select>
          </label>
          <TextField
            label={s.numberFilter}
            value={draft}
            dir="ltr"
            inputMode="numeric"
            onChange={(e) => {
              setDraft(e.target.value);
              if (!e.target.value) set({ number: '' });
            }}
          />
          <Button type="submit" variant="ghost">
            {t.auditLog.search}
          </Button>
        </form>
      </Card>
      <Card>
        {tickets.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {!tickets.isPending && !failed && rows.length === 0 && (
          <p className="text-sm text-slate-500" data-testid="no-tickets">
            {s.none}
          </p>
        )}
        {rows.length > 0 && (
          <table className="w-full text-sm" data-testid="tickets">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{s.columnNumber}</th>
                <th className="py-2 text-start font-medium">{s.columnSubject}</th>
                <th className="py-2 text-start font-medium">{s.statusFilter}</th>
                <th className="py-2 text-start font-medium">{s.priorityFilter}</th>
                <th className="py-2 text-start font-medium">{s.columnRequester}</th>
                <th className="py-2 text-start font-medium">{s.columnAssignee}</th>
                <th className="py-2 text-start font-medium">{s.columnLastMessage}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((ticket) => (
                <tr key={ticket.id} data-testid={`ticket-${ticket.number}`}>
                  <td className="py-2">
                    <Link
                      to="/support/$ticketId"
                      params={{ ticketId: ticket.id }}
                      className="font-mono font-semibold text-slate-900 underline"
                      dir="ltr"
                    >
                      {ticket.number}
                    </Link>
                  </td>
                  <td className="py-2">
                    <bdi>{ticket.subject}</bdi>
                    <span className="ms-2 text-xs text-slate-500">
                      {s.category[ticket.category] ?? ticket.category}
                    </span>
                  </td>
                  <td className="py-2">
                    <TicketStatusBadge status={ticket.status} />
                  </td>
                  <td className="py-2">
                    <TicketPriorityBadge priority={ticket.priority} />
                  </td>
                  <td className="py-2">
                    {ticket.requesterName ? <bdi>{ticket.requesterName}</bdi> : s.noRequester}
                  </td>
                  <td className="py-2">
                    {ticket.assigneeName ? <bdi>{ticket.assigneeName}</bdi> : s.unassigned}
                  </td>
                  <td className="py-2 text-slate-600">{formatTime(ticket.lastMessageAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mt-4">
          <LoadMore
            show={tickets.hasNextPage}
            busy={tickets.isFetchingNextPage}
            onClick={() => void tickets.fetchNextPage()}
          />
        </div>
      </Card>
    </div>
  );
}
