import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useRef, useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Badge, Button, Card, SelectField, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { useLive } from '../../lib/live';
import {
  type Attempt,
  attemptFor,
  isSupportNotification,
  TICKET_CATEGORIES,
  type TicketCategory,
  ticketTone,
  validBody,
  validSubject,
} from '../../lib/support';
import { useHydrated } from '../../lib/use-hydrated';
import { listTickets, openTicket } from '../../server/support.functions';
import { shortRef } from './stores.$storeId.orders';

/**
 * Support tickets of the signed-in member (T-SUPPORT-002, ADR-0040). The API decides which
 * tickets and which order the member may see; the page holds no rule of its own.
 */
export const Route = createFileRoute('/_authed/support/')({
  validateSearch: z.object({ orderId: z.uuid().optional().catch(undefined) }),
  component: SupportPage,
});

const ticketsKey = ['support-tickets'];

function SupportPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { orderId } = Route.useSearch();
  const listFn = useServerFn(listTickets);
  const queryClient = useQueryClient();
  const [writing, setWriting] = useState(false);
  useLive((event, payload) => {
    if (event === 'notification.created' && isSupportNotification(payload)) {
      void queryClient.invalidateQueries({ queryKey: ticketsKey });
    }
  });
  const query = useInfiniteQuery({
    queryKey: ticketsKey,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await listFn({ data: pageParam ? { cursor: pageParam } : {} });
      if (!r.ok) throw new Error(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
    staleTime: 0,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const when = (iso: string) =>
    new Intl.DateTimeFormat(intlLocale(locale), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t.support.title}</h1>
        {!writing && !orderId && (
          <Button className="ms-auto" onClick={() => setWriting(true)}>
            {t.support.newTicket}
          </Button>
        )}
      </div>
      <p className="max-w-3xl text-sm text-slate-600">{t.support.intro}</p>
      {(writing || orderId) && <NewTicket key={orderId ?? 'none'} orderId={orderId} />}
      <Card>
        {query.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {query.isError && <Alert>{query.error.message || t.support.loadFailed}</Alert>}
        {query.isSuccess && items.length === 0 && (
          <p className="text-sm text-slate-500" data-testid="tickets-empty">
            {t.support.none}
          </p>
        )}
        {items.length > 0 && (
          <ul className="divide-y divide-slate-100" data-testid="tickets">
            {items.map((ticket) => (
              <li key={ticket.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                <Link
                  to="/support/$ticketId"
                  params={{ ticketId: ticket.id }}
                  className="font-medium underline"
                >
                  <bdi>{ticket.subject}</bdi>
                </Link>
                <span data-testid="ticket-status" data-status={ticket.status}>
                  <Badge tone={ticketTone(ticket.status)}>
                    {t.support.statuses[ticket.status] ?? ticket.status}
                  </Badge>
                </span>
                <span className="text-slate-500">{t.support.number(ticket.number)}</span>
                <span className="ms-auto text-slate-500">
                  {t.support.updated(when(ticket.lastMessageAt))}
                </span>
              </li>
            ))}
          </ul>
        )}
        {query.hasNextPage && (
          <Button
            variant="ghost"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t.support.loadMore}
          </Button>
        )}
      </Card>
    </div>
  );
}

function NewTicket({ orderId }: { orderId: string | undefined }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const openFn = useServerFn(openTicket);
  const [category, setCategory] = useState<TicketCategory | ''>(orderId ? 'ORDER' : '');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tried, setTried] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const open = useMutation({
    mutationFn: (chosen: TicketCategory) => {
      attempt.current = attemptFor(attempt.current, [chosen, subject, body, orderId ?? ''], () =>
        crypto.randomUUID(),
      );
      return openFn({
        data: {
          idempotencyKey: attempt.current.key,
          category: chosen,
          subject: subject.trim(),
          body: body.trim(),
          ...(orderId ? { orderId } : {}),
        },
      });
    },
    onSuccess: async (r) => {
      if (!r.ok) return;
      await queryClient.invalidateQueries({ queryKey: ticketsKey });
      await navigate({ to: '/support/$ticketId', params: { ticketId: r.value.id } });
    },
  });
  const refused = open.data && !open.data.ok ? open.data.error : null;
  const refusedFields = new Set(refused?.details?.map((d) => d.field));

  return (
    <Card title={t.support.newTicket}>
      <form
        className="space-y-4"
        noValidate
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (category && validSubject(subject) && validBody(body)) open.mutate(category);
        }}
      >
        {orderId && (
          <p className="flex flex-wrap items-center gap-3 text-sm" data-testid="ticket-order">
            <span>{t.support.aboutOrder(shortRef(orderId))}</span>
            <Link to="/support" search={{}} className="underline">
              {t.support.removeOrder}
            </Link>
          </p>
        )}
        <SelectField
          label={t.support.category}
          value={category}
          onChange={(e) => setCategory(e.target.value as TicketCategory | '')}
        >
          <option value="">{t.support.chooseCategory}</option>
          {TICKET_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t.support.categories[c]}
            </option>
          ))}
        </SelectField>
        {tried && !category && <p className="text-xs text-red-600">{t.support.chooseCategory}</p>}
        <TextField
          label={t.support.subject}
          value={subject}
          dir="auto"
          errors={
            (tried && !validSubject(subject)) || refusedFields.has('subject')
              ? [t.support.subjectRule]
              : []
          }
          onChange={(e) => setSubject(e.target.value)}
        />
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-slate-700">{t.support.message}</span>
          <textarea
            value={body}
            dir="auto"
            rows={5}
            className="w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
            onChange={(e) => setBody(e.target.value)}
          />
          {((tried && !validBody(body)) || refusedFields.has('body')) && (
            <span className="mt-1 block text-xs text-red-600">{t.support.messageRule}</span>
          )}
        </label>
        {refused && <Alert>{describe(refused)}</Alert>}
        {open.isError && <Alert>{t.support.loadFailed}</Alert>}
        <Button type="submit" disabled={!hydrated || open.isPending}>
          {t.support.send}
        </Button>
      </form>
    </Card>
  );
}
