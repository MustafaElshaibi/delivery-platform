import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import {
  listTickets,
  openTicket,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
} from '../server/support.functions';
import { TicketPriorityBadge, TicketStatusBadge } from './support';
import { Alert, Button, Card, TextField } from './ui';

/**
 * The support tickets of one order, and a form for a new ticket or note (T-WEB-009). Opening a
 * ticket changes nothing on the order.
 */
export function OrderTickets({
  orderId,
  customerId,
  canManage,
}: {
  orderId: string;
  customerId: string;
  canManage: boolean;
}) {
  const t = useT();
  const s = t.support;
  const describe = useDescribeError();
  const listFn = useServerFn(listTickets);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const tickets = useQuery({
    queryKey: ['order-tickets', orderId],
    queryFn: () => listFn({ data: { orderId } }),
    staleTime: 0,
  });

  return (
    <Card title={s.orderPanel}>
      <div className="space-y-3 text-sm" data-testid="order-tickets">
        {tickets.isPending && <p className="text-slate-500">{t.common.loading}</p>}
        {tickets.data && !tickets.data.ok && <Alert>{describe(tickets.data.error)}</Alert>}
        {tickets.data?.ok && tickets.data.value.items.length === 0 && (
          <p className="text-slate-500">{s.noOrderTickets}</p>
        )}
        {tickets.data?.ok && tickets.data.value.items.length > 0 && (
          <ul className="divide-y divide-slate-100">
            {tickets.data.value.items.map((ticket) => (
              <li key={ticket.id} className="flex flex-wrap items-center gap-3 py-2">
                <Link
                  to="/support/$ticketId"
                  params={{ ticketId: ticket.id }}
                  className="font-mono font-semibold underline"
                  dir="ltr"
                >
                  {ticket.number}
                </Link>
                <bdi>{ticket.subject}</bdi>
                <TicketStatusBadge status={ticket.status} />
                <TicketPriorityBadge priority={ticket.priority} />
              </li>
            ))}
          </ul>
        )}
        {notice && (
          <p role="status" className="text-green-700">
            {notice}
          </p>
        )}
        {canManage && !writing && (
          <Button
            variant="ghost"
            onClick={() => {
              setNotice(null);
              setWriting(true);
            }}
          >
            {s.newTicket}
          </Button>
        )}
        {canManage && writing && (
          <NewTicketForm
            orderId={orderId}
            customerId={customerId}
            onDone={(message) => {
              setNotice(message);
              setWriting(false);
            }}
            onCancel={() => setWriting(false)}
          />
        )}
      </div>
    </Card>
  );
}

function NewTicketForm({
  orderId,
  customerId,
  onDone,
  onCancel,
}: {
  orderId: string;
  customerId: string;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const s = t.support;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const openFn = useServerFn(openTicket);
  const [form, setForm] = useState({
    category: 'ORDER' as (typeof TICKET_CATEGORIES)[number],
    priority: 'NORMAL' as (typeof TICKET_PRIORITIES)[number],
    subject: '',
    body: '',
    // Staff only unless chosen otherwise: nothing reaches the customer by accident.
    audience: 'NONE' as 'NONE' | 'CUSTOMER',
    visibility: 'INTERNAL' as 'INTERNAL' | 'PUBLIC',
  });
  // One key per content: a retry of the same submit replays the first result.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const set = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setKey(crypto.randomUUID());
  };
  const forCustomer = form.audience === 'CUSTOMER';
  const create = useMutation({
    mutationFn: () =>
      openFn({
        data: {
          idempotencyKey: key,
          orderId,
          category: form.category,
          priority: form.priority,
          subject: form.subject,
          body: form.body,
          visibility: forCustomer ? form.visibility : 'INTERNAL',
          ...(forCustomer
            ? { requesterId: customerId, requesterApp: 'CUSTOMER_APP' as const }
            : {}),
        },
      }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      await queryClient.invalidateQueries({ queryKey: ['order-tickets', orderId] });
      await queryClient.invalidateQueries({ queryKey: ['admin-tickets'] });
      onDone(s.created(result.value.number));
    },
  });
  const ready = form.subject.trim().length >= 3 && form.body.trim().length >= 1;
  const select = 'rounded-md border border-slate-300 px-3 py-2';

  return (
    <form
      className="space-y-3 border-t border-slate-200 pt-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <div className="flex flex-wrap gap-3">
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">{s.audience}</span>
          <select
            className={select}
            value={form.audience}
            onChange={(e) => set({ audience: e.target.value as 'NONE' | 'CUSTOMER' })}
            data-testid="new-ticket-audience"
          >
            <option value="NONE">{s.noteOnly}</option>
            <option value="CUSTOMER">{s.forCustomer}</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">{s.categoryFilter}</span>
          <select
            className={select}
            value={form.category}
            onChange={(e) => set({ category: e.target.value as typeof form.category })}
          >
            {TICKET_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {s.category[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">{s.priorityFilter}</span>
          <select
            className={select}
            value={form.priority}
            onChange={(e) => set({ priority: e.target.value as typeof form.priority })}
          >
            {TICKET_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {s.priority[p]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <TextField
        label={s.subject}
        value={form.subject}
        maxLength={140}
        dir="auto"
        onChange={(e) => set({ subject: e.target.value })}
        data-testid="new-ticket-subject"
      />
      {forCustomer && (
        <>
          <p className="text-amber-700">{s.subjectVisible}</p>
          <fieldset>
            <legend className="mb-1 font-medium text-slate-700">{s.kindLabel}</legend>
            {(['INTERNAL', 'PUBLIC'] as const).map((choice) => (
              <label key={choice} className="me-4 inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="new-visibility"
                  value={choice}
                  checked={form.visibility === choice}
                  onChange={() => set({ visibility: choice })}
                />
                {s.kind[choice]}
              </label>
            ))}
          </fieldset>
        </>
      )}
      <label className="block">
        <span className="mb-1 block font-medium text-slate-700">{s.body}</span>
        <textarea
          className="w-full rounded-md border border-slate-300 px-3 py-2"
          rows={3}
          maxLength={4000}
          dir="auto"
          value={form.body}
          onChange={(e) => set({ body: e.target.value })}
          data-testid="new-ticket-body"
        />
      </label>
      {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
      <div className="flex gap-3">
        <Button
          type="submit"
          disabled={!hydrated || create.isPending || !ready}
          data-testid="create-ticket"
        >
          {s.create}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t.common.cancel}
        </Button>
      </div>
    </form>
  );
}
