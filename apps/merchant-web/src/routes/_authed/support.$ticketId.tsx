import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useRef, useState } from 'react';
import { Alert, BackLink, Badge, Button, Card, Loading, TextArea } from '../../components/ui';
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
import { orderRef } from '../../lib/order-ref';
import { getTicket, replyToTicket } from '../../server/support.functions';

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

  const back = <BackLink to="/support" search={{}} label={t.support.back} />;
  if (ticket.isPending) return <Loading>{t.common.loading}</Loading>;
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
        <h1 className="ws-title-lg">
          <bdi>{v.subject}</bdi>
        </h1>
        <p className="flex flex-wrap items-center gap-3 ws-body-sm text-text-muted">
          <span>{t.support.number(v.number)}</span>
          <span data-testid="ticket-status" data-status={v.status}>
            <Badge tone={ticketTone(v.status)}>{t.support.statuses[v.status] ?? v.status}</Badge>
          </span>
          <span>{t.support.categories[v.category] ?? v.category}</span>
          {v.orderNumber && <span>{t.support.aboutOrder(orderRef(v.orderNumber))}</span>}
        </p>
      </div>
      <Card title={t.support.conversation}>
        <ul className="space-y-3" data-testid="ticket-messages">
          {v.messages.map((m) => (
            <li
              key={m.id}
              className={`max-w-[85%] rounded-card px-4 py-3 ${
                m.author === 'YOU' ? 'ms-auto bg-primary-soft' : 'bg-surface-sunken'
              }`}
            >
              <p className="font-medium">
                {m.author === 'YOU' ? t.support.you : t.support.support}
              </p>
              {/* The writer's own words: their direction, their line breaks, never markup. */}
              <p dir="auto" className="whitespace-pre-line">
                {m.body}
              </p>
              <p className="mt-1 ws-caption text-text-muted">{when(m.createdAt)}</p>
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
            <p className="ws-body-sm text-text-muted">{t.support.replyReopens}</p>
          )}
          <TextArea
            label={t.support.reply}
            value={text}
            dir="auto"
            rows={4}

            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" disabled={!hydrated || reply.isPending || !validBody(text)}>
            {t.support.sendReply}
          </Button>
        </form>
      ) : (
        <p className="ws-body-sm text-text-muted" data-testid="no-reply">
          {v.status === 'CLOSED' ? t.support.closed : t.support.reopenExpired}
        </p>
      )}
    </div>
  );
}
