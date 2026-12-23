import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Filter, LoadMore } from '../../components/directory';
import { TicketPriorityBadge, TicketStatusBadge, useFormatTime } from '../../components/support';
import { Alert, Button, Card, Loading, TextField } from '../../components/ui';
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
      <h1 className="ws-title-lg">{s.title}</h1>
      <Card>
        <p className="mb-4 ws-body-sm text-text-muted">{s.intro}</p>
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
          <label className="ws-field">
            <span className="ws-field__label">{s.sortLabel}</span>
            <select
              className="ws-input"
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
        {tickets.isPending && <Loading>{t.common.loading}</Loading>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {!tickets.isPending && !failed && rows.length === 0 && (
          <p className="ws-body-sm text-text-muted" data-testid="no-tickets">
            {s.none}
          </p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="tickets">
              <thead>
                <tr>
                  <th>{s.columnNumber}</th>
                  <th>{s.columnSubject}</th>
                  <th>{s.statusFilter}</th>
                  <th>{s.priorityFilter}</th>
                  <th>{s.columnRequester}</th>
                  <th>{s.columnAssignee}</th>
                  <th>{s.columnLastMessage}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((ticket) => (
                  <tr key={ticket.id} data-testid={`ticket-${ticket.number}`}>
                    <td>
                      <Link
                        to="/support/$ticketId"
                        params={{ ticketId: ticket.id }}
                        className="link font-mono"
                        dir="ltr"
                      >
                        {ticket.number}
                      </Link>
                    </td>
                    <td>
                      <bdi>{ticket.subject}</bdi>
                      <span className="ms-2 ws-caption text-text-muted">
                        {s.category[ticket.category] ?? ticket.category}
                      </span>
                    </td>
                    <td>
                      <TicketStatusBadge status={ticket.status} />
                    </td>
                    <td>
                      <TicketPriorityBadge priority={ticket.priority} />
                    </td>
                    <td>
                      {ticket.requesterName ? <bdi>{ticket.requesterName}</bdi> : s.noRequester}
                    </td>
                    <td>{ticket.assigneeName ? <bdi>{ticket.assigneeName}</bdi> : s.unassigned}</td>
                    <td className="text-text-muted">{formatTime(ticket.lastMessageAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
