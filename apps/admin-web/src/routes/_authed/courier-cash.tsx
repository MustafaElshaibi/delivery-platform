import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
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
  const t = useT();
  const { id } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const [courierId, setCourierId] = useState(id ?? '');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.cash.title}</h1>
      <Card title={t.cash.find}>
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
              label={t.cash.courierId}
              dir="ltr"
              value={courierId}
              onChange={(e) => setCourierId(e.target.value)}
            />
          </div>
          <Button type="submit">{t.cash.lookUp}</Button>
        </form>
      </Card>
      {id && (
        <CourierCashCard courierId={id} canRecord={hasPermission(profile, 'courier_cash.record')} />
      )}
    </div>
  );
}

function CourierCashCard({ courierId, canRecord }: { courierId: string; canRecord: boolean }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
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

  if (cash.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (cash.data && !cash.data.ok) return <Alert>{describe(cash.data.error)}</Alert>;
  if (!cash.data?.ok) return null;
  const c = cash.data.value;
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, exponent)} {c.currency}
    </bdi>
  );
  const dateTime = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <Card title={t.cash.custody}>
      <dl className="grid grid-cols-[14rem_1fr] gap-y-2 text-sm" data-testid="courier-cash">
        <dt className="text-slate-500">{t.cash.inHand}</dt>
        <dd className="font-semibold" data-testid="cash-held">
          {money(c.heldMinor)}
        </dd>
        <dt className="text-slate-500">{t.cash.inProgress}</dt>
        <dd>{money(c.activeExpectedMinor)}</dd>
        <dt className="text-slate-500">{t.cash.exposure}</dt>
        <dd>{money(c.exposureMinor)}</dd>
        <dt className="text-slate-500">{t.cash.limit}</dt>
        <dd data-testid="cash-limit">
          {c.limitMinor === null ? (
            <span className="text-red-700">{t.cash.noLimit}</span>
          ) : (
            <>
              {money(c.limitMinor)}{' '}
              <span className="text-xs text-slate-500">
                ({c.limitSource === 'COURIER' ? t.cash.ownLimit : t.cash.marketDefault})
              </span>
            </>
          )}{' '}
          <Link
            to="/policies"
            search={{ scope: 'COURIER', subjectId: courierId }}
            className="text-xs underline"
          >
            {t.cash.change}
          </Link>
        </dd>
        <dt className="text-slate-500">{t.cash.collectedHandedIn}</dt>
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
            if (!minor || minor === '0') return setProblem(t.cash.positiveAmount);
            setProblem(null);
            record.mutate(minor);
          }}
        >
          <TextField
            label={t.cash.handedIn(c.currency)}
            inputMode="decimal"
            dir="ltr"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <TextField
            label={t.cash.receipt}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" disabled={!hydrated || record.isPending || !amount.trim()}>
            {t.cash.record}
          </Button>
          {problem && (
            <div className="md:col-span-3">
              <Alert>{problem}</Alert>
            </div>
          )}
          {record.data && !record.data.ok && (
            <div className="md:col-span-3">
              <Alert>{describe(record.data.error)}</Alert>
            </div>
          )}
        </form>
      )}

      <h3 className="mt-6 mb-2 font-semibold">{t.cash.handovers}</h3>
      {c.handovers.length === 0 ? (
        <p className="text-sm text-slate-500">{t.cash.noneRecorded}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm" data-testid="handovers">
          {c.handovers.map((h) => (
            <li key={h.id} className="flex gap-4 py-2">
              <span className="font-medium">{money(h.amountMinor)}</span>
              <span className="text-slate-500">{dateTime.format(new Date(h.createdAt))}</span>
              {h.note && <span>“{h.note}”</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
