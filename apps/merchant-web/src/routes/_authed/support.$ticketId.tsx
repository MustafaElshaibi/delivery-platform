import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useRef, useState } from 'react';
import { Alert, Badge, Button, Card } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { useLive } from '../../lib/live';
import {
  type Attempt,
  attemptFor,
  isSupportNotification,
  ticketTone,
  validBody,
} from '../../lib/support';
import { useHydrated } from '../../lib/use-hydrated';
import { getTicket, replyToTicket } from '../../server/support.functions';
import { shortRef } from './stores.$storeId.orders';

/**
 * One support ticket and its public conversation. The API says whether a reply is accepted
 * (`canReply`); replying to a resolved ticket reopens it.
 */
export const Route = createFileRoute('/_authed/support/$ticketId')({ component: TicketPage });

function TicketPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const { ticketId } = Route.useParams();
  const queryClient = useQueryClient();
  const getFn = useServerFn(getTicket);
  const replyFn = useServerFn(replyToTicket);
  const key = ['support-ticket', ticketId];
  const [text, setText] = useState('');
  const attempt = useRef<Attempt | null>(null);
  useLive((event, payload) => {
    if (event === 'notification.created' && isSupportNotification(payload)) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  });
  const ticket = useQuery({
    queryKey: key,
    queryFn: () => getFn({ data: { ticketId } }),
    retry: false,
    staleTime: 0,
  });
  const reply = useMutation({
    mutationFn: () => {
      attempt.current = attemptFor(attempt.current, [text], () => crypto.randomUUID());
      return replyFn({
        data: { ticketId, idempotencyKey: attempt.current.key, body: text.trim() },
      });
    },
    onSuccess: async (r) => {
      if (r.ok) {
        setText('');
        attempt.current = null;
      }
      // A refusal can mean the ticket changed meanwhile (closed, window passed).
      await queryClient.invalidateQueries({ queryKey: key });
      await queryClient.invalidateQueries({ queryKey: ['support-tickets'] });
    },
  });

  const back = (
    <Link to="/support" search={{}} className="text-sm underline">
      {t.support.back}
    </Link>
  );
  if (ticket.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (ticket.isError || !ticket.data.ok) {
    return (
      <div className="space-y-4">
        {back}
        <Alert>
          {ticket.data && !ticket.data.ok ? describe(ticket.data.error) : t.support.loadFailed}
        </Alert>
      </div>
    );
  }
  const v = ticket.data.value;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(intlLocale(locale), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));

  return (
    <div className="space-y-6">
      {back}
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">
          <bdi>{v.subject}</bdi>
        </h1>
        <p className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <span>{t.support.number(v.number)}</span>
          <span data-testid="ticket-status" data-status={v.status}>
            <Badge tone={ticketTone(v.status)}>{t.support.statuses[v.status] ?? v.status}</Badge>
          </span>
          <span>{t.support.categories[v.category] ?? v.category}</span>
          {v.orderId && <span>{t.support.aboutOrder(shortRef(v.orderId))}</span>}
        </p>
      </div>
      <Card title={t.support.conversation}>
        <ul className="space-y-3" data-testid="ticket-messages">
          {v.messages.map((m) => (
            <li
              key={m.id}
              className={`max-w-[85%] rounded-lg p-3 text-sm ${
                m.author === 'YOU' ? 'ms-auto bg-slate-100' : 'border border-slate-200'
              }`}
            >
              <p className="font-medium">
                {m.author === 'YOU' ? t.support.you : t.support.support}
              </p>
              {/* The writer's own words: their direction, their line breaks, never markup. */}
              <p dir="auto" className="whitespace-pre-line">
                {m.body}
              </p>
              <p className="mt-1 text-xs text-slate-500">{when(m.createdAt)}</p>
            </li>
          ))}
        </ul>
      </Card>
      {reply.data && !reply.data.ok && <Alert>{describe(reply.data.error)}</Alert>}
      {reply.isError && <Alert>{t.support.loadFailed}</Alert>}
      {v.canReply ? (
        <form
          className="space-y-3"
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            if (validBody(text)) reply.mutate();
          }}
        >
          {v.status === 'RESOLVED' && (
            <p className="text-sm text-slate-600">{t.support.replyReopens}</p>
          )}
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.support.reply}</span>
            <textarea
              value={text}
              dir="auto"
              rows={4}
              className="w-full rounded-md border border-slate-300 px-3 py-2 outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={!hydrated || reply.isPending || !validBody(text)}>
            {t.support.sendReply}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-slate-600" data-testid="no-reply">
          {v.status === 'CLOSED' ? t.support.closed : t.support.reopenExpired}
        </p>
      )}
    </div>
  );
}
