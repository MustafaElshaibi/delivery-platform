import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { courierCash, recordCashHandover, policyView } from '../../server/policies.functions';

/**
 * A courier's cash custody (D-012): cash in hand, cash of deliveries in progress, the effective
 * limit and where it comes from, and the handovers Finance recorded. Recording a handover lowers
 * the cash in hand (never below zero) and is audited.
 */
export const Route = createFileRoute('/_authed/courier-cash')({
  validateSearch: z.object({ id: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'courier_cash.read')) throw redirect({ to: '/' });
  },
  component: CourierCashPage,
});

function CourierCashPage() {
  const { id } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const [courierId, setCourierId] = useState(id ?? '');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Courier cash</h1>
      <Card title="Find a courier">
        <form
          className="flex items-end gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (z.uuid().safeParse(courierId.trim()).success) {
              void navigate({ search: { id: courierId.trim() } });
            }
          }}
        >
          <div className="w-96">
            <TextField
              label="Courier ID"
              value={courierId}
              onChange={(e) => setCourierId(e.target.value)}
            />
          </div>
          <Button type="submit">Look up</Button>
        </form>
      </Card>
      {id && (
        <CourierCashCard courierId={id} canRecord={hasPermission(profile, 'courier_cash.record')} />
      )}
    </div>
  );
}

function CourierCashCard({ courierId, canRecord }: { courierId: string; canRecord: boolean }) {
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const cashFn = useServerFn(courierCash);
  const viewFn = useServerFn(policyView);
  const recordFn = useServerFn(recordCashHandover);
  const cash = useQuery({
    queryKey: ['admin-courier-cash', courierId],
    queryFn: () => cashFn({ data: { courierId } }),
    staleTime: 0,
  });
  // The currency's minor-unit digits come with the policy view of this courier.
  const limit = useQuery({
    queryKey: ['admin-policy', 'courier.cash_limit', 'COURIER', courierId],
    queryFn: () =>
      viewFn({ data: { key: 'courier.cash_limit', scope: 'COURIER', subjectId: courierId } }),
    staleTime: 0,
  });
  const exponent = limit.data?.ok ? (limit.data.value.currencyExponent ?? 0) : 0;
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const record = useMutation({
    mutationFn: (amountMinor: string) =>
      recordFn({ data: { courierId, amountMinor, ...(note.trim() ? { note } : {}) } }),
    onSuccess: async (result) => {
      if (result.ok) {
        setAmount('');
        setNote('');
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-courier-cash', courierId] });
    },
  });

  if (cash.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (cash.data && !cash.data.ok) return <Alert>{describeFailure(cash.data.error)}</Alert>;
  if (!cash.data?.ok) return null;
  const c = cash.data.value;
  const money = (minor: string) => `${formatMinor(minor, exponent)} ${c.currency}`;

  return (
    <Card title="Cash custody">
      <dl className="grid grid-cols-[14rem_1fr] gap-y-2 text-sm" data-testid="courier-cash">
        <dt className="text-slate-500">Cash in hand</dt>
        <dd className="font-semibold" data-testid="cash-held">
          {money(c.heldMinor)}
        </dd>
        <dt className="text-slate-500">Deliveries in progress</dt>
        <dd>{money(c.activeExpectedMinor)}</dd>
        <dt className="text-slate-500">Exposure</dt>
        <dd>{money(c.exposureMinor)}</dd>
        <dt className="text-slate-500">Limit</dt>
        <dd data-testid="cash-limit">
          {c.limitMinor === null ? (
            <span className="text-red-700">
              None configured: this courier gets no cash deliveries.
            </span>
          ) : (
            <>
              {money(c.limitMinor)}{' '}
              <span className="text-xs text-slate-500">
                ({c.limitSource === 'COURIER' ? "this courier's own limit" : 'market default'})
              </span>
            </>
          )}{' '}
          <Link
            to="/policies"
            search={{ scope: 'COURIER', subjectId: courierId }}
            className="text-xs underline"
          >
            Change
          </Link>
        </dd>
        <dt className="text-slate-500">Collected / handed in, ever</dt>
        <dd>
          {money(c.collectedMinor)} / {money(c.handedInMinor)}
        </dd>
      </dl>

      {canRecord && (
        <form
          className="mt-6 grid gap-3 rounded-lg bg-slate-50 p-4 md:grid-cols-[12rem_1fr_auto] md:items-end"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const minor = toMinor(amount, exponent);
            if (!minor || minor === '0') return setProblem('Enter a positive amount.');
            setProblem(null);
            record.mutate(minor);
          }}
        >
          <TextField
            label={`Cash handed in (${c.currency})`}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <TextField
            label="Receipt number or note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" disabled={!hydrated || record.isPending || !amount.trim()}>
            Record handover
          </Button>
          {problem && (
            <div className="md:col-span-3">
              <Alert>{problem}</Alert>
            </div>
          )}
          {record.data && !record.data.ok && (
            <div className="md:col-span-3">
              <Alert>{describeFailure(record.data.error)}</Alert>
            </div>
          )}
        </form>
      )}

      <h3 className="mt-6 mb-2 font-semibold">Handovers</h3>
      {c.handovers.length === 0 ? (
        <p className="text-sm text-slate-500">None recorded.</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm" data-testid="handovers">
          {c.handovers.map((h) => (
            <li key={h.id} className="flex gap-4 py-2">
              <span className="font-medium">{money(h.amountMinor)}</span>
              <span className="text-slate-500">{new Date(h.createdAt).toLocaleString()}</span>
              {h.note && <span>“{h.note}”</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
