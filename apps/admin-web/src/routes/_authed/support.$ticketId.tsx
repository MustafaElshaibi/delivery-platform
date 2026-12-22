import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { IdRef, PartyRef } from '../../components/party-ref';
import { TicketPriorityBadge, TicketStatusBadge, useFormatTime } from '../../components/support';
import { Alert, Button, Card } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { shortRef } from '../../lib/delivery-labels';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  addTicketMessage,
  assignTicket,
  getTicket,
  setTicketPriority,
  setTicketStatus,
  TICKET_PRIORITIES,
  type SupportTicket,
} from '../../server/support.functions';

/**
 * One ticket (T-WEB-009): the thread with internal notes set apart, the reply form (an internal
 * note unless the writer chooses otherwise), assignment, priority, status and history. Nothing
 * here touches the order or any money: the links lead to those screens.
 */
export const Route = createFileRoute('/_authed/support/$ticketId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'support.read')) throw redirect({ to: '/' });
  },
  component: TicketPage,
});

const ticketKey = (id: string) => ['admin-ticket', id];

function TicketPage() {
  const t = useT();
  const describe = useDescribeError();
  const { ticketId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const getFn = useServerFn(getTicket);
  const ticket = useQuery({
    queryKey: ticketKey(ticketId),
    queryFn: () => getFn({ data: { ticketId } }),
    staleTime: 0,
  });
  const manage = hasPermission(profile, 'support.manage');

  return (
    <div className="space-y-6">
      <Link to="/support" className="text-sm text-slate-600 underline">
        {t.support.back}
      </Link>
      {ticket.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {ticket.data && !ticket.data.ok && <Alert>{describe(ticket.data.error)}</Alert>}
      {ticket.data?.ok && (
        <>
          <Summary ticket={ticket.data.value} profile={profile} />
          <Conversation ticket={ticket.data.value} />
          {manage && <WriteForm ticket={ticket.data.value} />}
          {manage && <Actions ticket={ticket.data.value} myId={profile.id} />}
          <History ticket={ticket.data.value} />
        </>
      )}
    </div>
  );
}

function Summary({
  ticket,
  profile,
}: {
  ticket: SupportTicket;
  profile: { permissions: string[] };
}) {
  const t = useT();
  const s = t.support;
  const formatTime = useFormatTime();
  const can = (p: string) => hasPermission(profile, p);
  const requesterId = ticket.requesterId;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{s.ticket(ticket.number)}</h1>
        <TicketStatusBadge status={ticket.status} />
        <TicketPriorityBadge priority={ticket.priority} />
        <span className="text-sm text-slate-500">
          {s.category[ticket.category] ?? ticket.category}
        </span>
      </div>
      <Card>
        <h2 className="mb-3 text-lg font-semibold">
          <bdi>{ticket.subject}</bdi>
        </h2>
        <dl className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <dt className="font-medium">{s.requester}:</dt>
            <dd className="flex flex-wrap items-center gap-2">
              {requesterId ? (
                <>
                  <PartyRef id={requesterId} name={ticket.requesterName} />
                  {ticket.requesterApp && (
                    <span className="text-slate-500">{s.app[ticket.requesterApp]}</span>
                  )}
                  {ticket.requesterApp === 'CUSTOMER_APP' &&
                    can('users.read') &&
                    can('orders.read') && (
                      <Link
                        to="/customers/$customerId"
                        params={{ customerId: requesterId }}
                        className="underline"
                      >
                        {s.customerProfile}
                      </Link>
                    )}
                  {ticket.requesterApp === 'COURIER_APP' &&
                    can('deliveries.manage') &&
                    can('courier_cash.read') && (
                      <Link
                        to="/courier-directory/$courierId"
                        params={{ courierId: requesterId }}
                        className="underline"
                      >
                        {s.courierProfile}
                      </Link>
                    )}
                </>
              ) : (
                s.noRequester
              )}
            </dd>
          </div>
          {ticket.orderId && (
            <div className="flex flex-wrap items-center gap-2">
              <dt className="font-medium">{s.order}:</dt>
              <dd>
                {can('orders.read') ? (
                  <Link
                    to="/orders/$orderId"
                    params={{ orderId: ticket.orderId }}
                    className="font-mono underline"
                    dir="ltr"
                    data-testid="ticket-order"
                  >
                    {shortRef(ticket.orderId)}
                  </Link>
                ) : (
                  <IdRef id={ticket.orderId} />
                )}
              </dd>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <dt className="font-medium">{s.openedBy}:</dt>
            <dd>
              <bdi>{ticket.openedByName ?? '—'}</bdi> · {formatTime(ticket.createdAt)}
            </dd>
          </div>
          <div className="flex flex-wrap gap-2">
            <dt className="font-medium">{s.columnAssignee}:</dt>
            <dd data-testid="ticket-assignee">
              {ticket.assigneeName ? <bdi>{ticket.assigneeName}</bdi> : s.unassigned}
            </dd>
          </div>
          {ticket.resolutionNote && (
            <div>
              <dt className="font-medium">{s.resolution}:</dt>
              <dd data-testid="resolution-note">
                <bdi className="whitespace-pre-wrap">{ticket.resolutionNote}</bdi>
                <span className="block text-slate-500">
                  {s.resolvedBy} <bdi>{ticket.resolvedByName ?? '—'}</bdi>
                  {ticket.resolvedAt ? ` · ${formatTime(ticket.resolvedAt)}` : ''}
                </span>
              </dd>
            </div>
          )}
        </dl>
      </Card>
    </>
  );
}

function Conversation({ ticket }: { ticket: SupportTicket }) {
  const t = useT();
  const s = t.support;
  const formatTime = useFormatTime();
  return (
    <Card title={s.conversation}>
      <ol className="space-y-3 text-sm" data-testid="thread">
        {ticket.messages.map((m) => {
          const internal = m.visibility === 'INTERNAL';
          return (
            <li
              key={m.id}
              data-visibility={m.visibility}
              className={
                internal
                  ? 'rounded-md border border-dashed border-amber-400 bg-amber-50 p-3'
                  : 'rounded-md border border-slate-200 p-3'
              }
            >
              <p className="mb-1 flex flex-wrap gap-x-2 text-xs text-slate-500">
                <span className="font-medium text-slate-700">
                  <bdi>{m.authorName ?? s.author[m.authorType] ?? m.authorType}</bdi>
                </span>
                <span>{s.author[m.authorType] ?? m.authorType}</span>
                <span>{formatTime(m.createdAt)}</span>
                <span className={internal ? 'font-semibold text-amber-800' : ''}>
                  {internal ? s.internalBadge : s.publicBadge}
                </span>
              </p>
              <p className="whitespace-pre-wrap" dir="auto">
                {m.body}
              </p>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** Reloads this ticket, the lists and nothing else. */
function useReload(ticketId: string) {
  const queryClient = useQueryClient();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: ticketKey(ticketId) });
    await queryClient.invalidateQueries({ queryKey: ['admin-tickets'] });
    await queryClient.invalidateQueries({ queryKey: ['order-tickets'] });
  };
}

function WriteForm({ ticket }: { ticket: SupportTicket }) {
  const t = useT();
  const s = t.support;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const reload = useReload(ticket.id);
  const sendFn = useServerFn(addTicketMessage);
  // Internal note unless the writer says otherwise: nothing reaches the requester by accident.
  const [kind, setKind] = useState<'INTERNAL' | 'PUBLIC'>('INTERNAL');
  const [body, setBody] = useState('');
  // One key per text: a retry of the same submit replays the first result.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const closed = ticket.status === 'CLOSED';
  const canReply = !closed && ticket.requesterId !== null;
  const visibility = canReply ? kind : 'INTERNAL';
  const send = useMutation({
    mutationFn: () =>
      sendFn({ data: { ticketId: ticket.id, idempotencyKey: key, body, visibility } }),
    onSuccess: async (result) => {
      if (result.ok) {
        setBody('');
        setKind('INTERNAL');
        setKey(crypto.randomUUID());
      }
      await reload();
    },
  });
  const change = (next: () => void) => {
    next();
    setKey(crypto.randomUUID());
  };

  return (
    <Card title={s.writeTitle}>
      <form
        className="space-y-3 text-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        <fieldset>
          <legend className="mb-1 font-medium text-slate-700">{s.kindLabel}</legend>
          {(['INTERNAL', 'PUBLIC'] as const).map((choice) => (
            <label key={choice} className="me-4 inline-flex items-center gap-2">
              <input
                type="radio"
                name="visibility"
                value={choice}
                checked={visibility === choice}
                disabled={choice === 'PUBLIC' && !canReply}
                onChange={() => change(() => setKind(choice))}
              />
              {s.kind[choice]}
            </label>
          ))}
          {!canReply && (
            <p className="mt-1 text-slate-500">{closed ? s.noReplyClosed : s.noReplyNoRequester}</p>
          )}
        </fieldset>
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">
            {visibility === 'PUBLIC' ? s.replyLabel : s.noteLabel}
          </span>
          <textarea
            className={`w-full rounded-md border px-3 py-2 ${
              visibility === 'PUBLIC' ? 'border-slate-300' : 'border-amber-400 bg-amber-50'
            }`}
            rows={4}
            maxLength={4000}
            dir="auto"
            value={body}
            onChange={(e) => change(() => setBody(e.target.value))}
            data-testid="message-body"
          />
        </label>
        {send.data && !send.data.ok && <Alert>{describe(send.data.error)}</Alert>}
        <Button
          type="submit"
          disabled={!hydrated || send.isPending || body.trim().length === 0}
          data-testid="send-message"
        >
          {visibility === 'PUBLIC' ? s.sendReply : s.addNote}
        </Button>
      </form>
    </Card>
  );
}

type Priority = (typeof TICKET_PRIORITIES)[number];

function Actions({ ticket, myId }: { ticket: SupportTicket; myId: string }) {
  const t = useT();
  const s = t.support;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const reload = useReload(ticket.id);
  const assignFn = useServerFn(assignTicket);
  const priorityFn = useServerFn(setTicketPriority);
  const statusFn = useServerFn(setTicketStatus);
  const [priority, setPriority] = useState<Priority | ''>('');
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');
  const version = { ticketId: ticket.id, expectedVersion: ticket.version };

  const action = useMutation({
    mutationFn: (run: () => Promise<{ ok: boolean } & Record<string, unknown>>) => run(),
    onSuccess: async (result) => {
      if (result.ok) {
        setPriority('');
        setStatus('');
        setReason('');
        setResolutionNote('');
      }
      await reload();
    },
  });
  const failure = action.data && !action.data.ok ? action.data.error : null;
  const busy = !hydrated || action.isPending;
  const reopening = ticket.status === 'RESOLVED' && status === 'OPEN';
  const statusReady =
    status !== '' &&
    (status !== 'RESOLVED' || resolutionNote.trim().length >= 3) &&
    (!reopening || reason.trim().length >= 3);

  if (ticket.status === 'CLOSED') {
    return (
      <Card title={s.actions}>
        <p className="text-sm text-slate-600">{s.closedNote}</p>
      </Card>
    );
  }
  return (
    <Card title={s.actions}>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          {ticket.assigneeId !== myId && (
            <Button
              disabled={busy}
              data-testid="assign-me"
              onClick={() =>
                action.mutate(() => assignFn({ data: { ...version, assigneeId: myId } }))
              }
            >
              {s.assignToMe}
            </Button>
          )}
          {ticket.assigneeId && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                action.mutate(() => assignFn({ data: { ...version, assigneeId: null } }))
              }
            >
              {s.unassign}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block font-medium text-slate-700">{s.priorityFilter}</span>
            <select
              className="rounded-md border border-slate-300 px-3 py-2"
              value={priority || ticket.priority}
              onChange={(e) => setPriority(e.target.value as Priority)}
              data-testid="ticket-priority"
            >
              {TICKET_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {s.priority[p]}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="ghost"
            disabled={busy || priority === '' || priority === ticket.priority}
            onClick={() =>
              action.mutate(() =>
                priorityFn({ data: { ...version, priority: priority as Priority } }),
              )
            }
          >
            {s.savePriority}
          </Button>
        </div>
        <form
          className="space-y-3 border-t border-slate-200 pt-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate(() =>
              statusFn({
                data: {
                  ...version,
                  status: status as 'OPEN',
                  ...(reason.trim().length >= 3 ? { reason } : {}),
                  ...(status === 'RESOLVED' ? { resolutionNote } : {}),
                },
              }),
            );
          }}
        >
          <label className="block">
            <span className="mb-1 block font-medium text-slate-700">{s.statusLabel}</span>
            <select
              className="rounded-md border border-slate-300 px-3 py-2"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              data-testid="ticket-next-status"
            >
              <option value="">{s.chooseStatus}</option>
              {ticket.nextStatuses.map((next) => (
                <option key={next} value={next}>
                  {s.status[next] ?? next}
                </option>
              ))}
            </select>
          </label>
          {status === 'RESOLVED' && (
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700">{s.resolutionLabel}</span>
              <textarea
                className="w-full rounded-md border border-slate-300 px-3 py-2"
                rows={2}
                maxLength={1000}
                dir="auto"
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                data-testid="resolution-input"
              />
            </label>
          )}
          {reopening && (
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700">{s.reasonLabel}</span>
              <input
                className="w-full rounded-md border border-slate-300 px-3 py-2"
                maxLength={1000}
                dir="auto"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          <Button type="submit" disabled={busy || !statusReady} data-testid="change-status">
            {s.changeStatus}
          </Button>
        </form>
        {failure ? <Alert>{describe(failure as { code: string; message: string })}</Alert> : null}
      </div>
    </Card>
  );
}

function History({ ticket }: { ticket: SupportTicket }) {
  const t = useT();
  const s = t.support;
  const formatTime = useFormatTime();
  const value = (kind: string, v: string | null) => {
    if (v === null) return kind === 'ASSIGNEE' ? s.unassigned : '—';
    if (kind === 'STATUS') return s.status[v] ?? v;
    if (kind === 'PRIORITY') return s.priority[v] ?? v;
    return v;
  };
  return (
    <Card title={s.history}>
      <ol className="space-y-1 text-sm" data-testid="ticket-history">
        {ticket.events.map((e) => (
          <li key={e.id}>
            <span className="text-slate-500">{formatTime(e.createdAt)}</span> ·{' '}
            {s.eventKind[e.kind] ?? e.kind}: <bdi>{value(e.kind, e.from)}</bdi>
            {' → '}
            <bdi>{value(e.kind, e.to)}</bdi> ·{' '}
            <bdi>{e.actorName ?? s.author[e.actorType] ?? e.actorType}</bdi>
            {e.reason ? (
              <>
                {' · '}
                <bdi>“{e.reason}”</bdi>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}
