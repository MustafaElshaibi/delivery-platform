import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { CashHandInForm, HandInList } from '../../components/cash-hand-in';
import { CourierOwnChange } from '../../components/cash-answers';
import { CourierCashPicker } from '../../components/courier-cash-picker';
import { CashReview } from '../../components/cash-review';
import { Alert, Button, Card, Loading, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { closeCourierCash } from '../../server/cash.functions';
import { courierCash, policyView } from '../../server/policies.functions';

/**
 * A courier's cash custody (D-012): cash in hand, cash of deliveries in progress, the effective
 * limit and where it comes from, and the hand-ins Finance recorded order by order. A hand-in lowers
 * the cash in hand (never below zero), has a numbered receipt and is audited.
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
      <h1 className="ws-title-lg">{t.cash.title}</h1>
      <Card title={t.cash.find}>
        <CourierCashPicker current={id} />
        <form
          className="mt-5 border-t border-border pt-5 flex flex-wrap items-end gap-3"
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
          <Button type="submit" variant="ghost">
            {t.cash.lookUp}
          </Button>
        </form>
      </Card>
      {id && (
        <CourierCashCard
          key={id}
          courierId={id}
          canRecord={hasPermission(profile, 'courier_cash.record')}
          viewerId={profile.id}
        />
      )}
    </div>
  );
}

function CourierCashCard({
  courierId,
  canRecord,
  viewerId,
}: {
  courierId: string;
  canRecord: boolean;
  viewerId: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const cashFn = useServerFn(courierCash);
  const viewFn = useServerFn(policyView);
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
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  if (cash.isPending) return <Loading>{t.common.loading}</Loading>;
  if (cash.data && !cash.data.ok) return <Alert>{describe(cash.data.error)}</Alert>;
  if (!cash.data?.ok) return null;
  const c = cash.data.value;
  const merchant = c.kind === 'MERCHANT';
  const employer = c.employerName ?? t.merchantCouriers.theStore;
  // A merchant courier has no platform cash limit; platform cash still held can be recorded.
  const handovers = canRecord && !(merchant && c.heldMinor === '0');
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, exponent)} {c.currency}
    </bdi>
  );
  return (
    <Card title={t.cash.custody}>
      {merchant && (
        <p className="mb-4 ws-body-sm text-text-muted" data-testid="merchant-cash-note">
          {t.merchantCouriers.cashNote(employer)}
        </p>
      )}
      <dl className="grid sm:grid-cols-[14rem_1fr] gap-y-2 ws-body-sm" data-testid="courier-cash">
        <dt className="text-text-muted">{t.cash.inHand}</dt>
        <dd className="font-semibold" data-testid="cash-held">
          {money(c.heldMinor)}
        </dd>
        <dt className="text-text-muted">{t.cash.books}</dt>
        <dd data-testid="cash-books">
          {money(c.booksMinor)}
          {c.booksMinor !== c.heldMinor && (
            <span className="ms-2 ws-caption text-warning">{t.cash.booksDiffer}</span>
          )}
        </dd>
        <dt className="text-text-muted">{t.cash.openShortage}</dt>
        <dd data-testid="cash-open-shortage">{money(c.openShortageMinor)}</dd>
        <dt className="text-text-muted">{t.cash.inProgress}</dt>
        <dd>{money(c.activeExpectedMinor)}</dd>
        <dt className="text-text-muted">{t.cash.exposure}</dt>
        <dd>{money(c.exposureMinor)}</dd>
        {!merchant && (
          <>
            <dt className="text-text-muted">{t.cash.marketLimit}</dt>
            <dd data-testid="cash-market-limit">
              {c.marketLimitMinor === null ? t.cash.noneSet : money(c.marketLimitMinor)}
            </dd>
            <dt className="text-text-muted">{t.cash.courierLimit}</dt>
            <dd data-testid="cash-courier-limit">
              {c.courierLimitMinor === null ? t.cash.usesMarket : money(c.courierLimitMinor)}
            </dd>
            <dt className="text-text-muted">{t.cash.limit}</dt>
            <dd data-testid="cash-limit">
              {c.limitMinor === null ? (
                <span className="text-danger">{t.cash.noLimit}</span>
              ) : (
                <>
                  {money(c.limitMinor)}{' '}
                  <span className="ws-caption text-text-muted">
                    ({c.limitSource === 'COURIER' ? t.cash.ownLimit : t.cash.marketDefault})
                  </span>
                </>
              )}{' '}
              <Link
                to="/policies"
                search={{ scope: 'COURIER', subjectId: courierId }}
                className="link ws-caption"
              >
                {t.cash.change}
              </Link>
            </dd>
            <dt className="text-text-muted">{t.cash.remaining}</dt>
            <dd data-testid="cash-remaining">
              {c.remainingMinor === null ? (
                '—'
              ) : c.remainingMinor.startsWith('-') ? (
                <span className="text-danger">
                  {money(c.remainingMinor.slice(1))} {t.cash.overLimit}
                </span>
              ) : (
                money(c.remainingMinor)
              )}
            </dd>
          </>
        )}
        <dt className="text-text-muted">{t.cash.collectedHandedIn}</dt>
        <dd>
          {money(c.collectedMinor)} / {money(c.handedInMinor)}
        </dd>
      </dl>

      {handovers && (
        <CashHandInForm cash={c} exponent={exponent} selected={selected} onSelect={setSelected} />
      )}

      {canRecord && c.heldMinor !== '0' && (
        <CloseCash
          courierId={courierId}
          heldMinor={c.heldMinor}
          paymentIds={[...selected]}
          currency={c.currency}
          exponent={exponent}
        />
      )}

      <CourierOwnChange courierId={courierId} />

      <h3 className="mt-6 mb-2 font-semibold">{t.cash.differences}</h3>
      <CashReview
        marketId={c.marketId}
        courierId={courierId}
        exponent={exponent}
        canDecide={canRecord}
        viewerId={viewerId}
        onlyOpen={false}
      />

      <h3 className="mt-6 mb-2 font-semibold">{t.handIns.history}</h3>
      <HandInList cash={c} exponent={exponent} />
    </Card>
  );
}

/**
 * Close the courier's cash (T-SETTLEMENT-003): what was counted is handed in; anything missing is
 * recorded as a shortage for review, with a reason. Never courier debt here (D-012).
 */
function CloseCash({
  courierId,
  heldMinor,
  paymentIds,
  currency,
  exponent,
}: {
  courierId: string;
  heldMinor: string;
  /** Ticked orders: the counted amount covers these first. */
  paymentIds: string[];
  currency: string;
  exponent: number;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const closeFn = useServerFn(closeCourierCash);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const close = useMutation({
    mutationFn: (countedMinor: string) =>
      closeFn({
        data: {
          courierId,
          countedMinor,
          expectedHeldMinor: heldMinor,
          ...(paymentIds.length ? { paymentIds } : {}),
          ...(reason.trim() ? { reason } : {}),
        },
      }),
    onSuccess: async (result) => {
      if (result.ok) {
        setCounted('');
        setReason('');
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-courier-cash', courierId] });
      await queryClient.invalidateQueries({ queryKey: ['admin-cash-discrepancies'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-cash-reconciliation'] });
    },
  });
  const minor = toMinor(counted, exponent);
  const short =
    minor !== null && BigInt(minor) < BigInt(heldMinor)
      ? (BigInt(heldMinor) - BigInt(minor)).toString()
      : null;

  return (
    <form
      className="mt-6 grid gap-3 rounded-control border border-border p-4 md:grid-cols-[12rem_1fr_auto] md:items-end"
      noValidate
      data-testid="close-cash"
      onSubmit={(e) => {
        e.preventDefault();
        if (minor === null) return setProblem(t.cash.countedAmount);
        setProblem(null);
        close.mutate(minor);
      }}
    >
      <div className="md:col-span-3">
        <h3 className="font-semibold">{t.cash.closeTitle}</h3>
        <p className="ws-body-sm text-text-muted">{t.cash.closeIntro}</p>
      </div>
      <TextField
        label={t.cash.counted(currency)}
        inputMode="decimal"
        dir="ltr"
        value={counted}
        onChange={(e) => setCounted(e.target.value)}
      />
      <TextField
        label={t.cash.shortReason}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <Button
        type="submit"
        variant="danger"
        disabled={!hydrated || close.isPending || !counted.trim()}
      >
        {t.cash.close}
      </Button>
      {short && (
        <p className="ws-body-sm text-warning md:col-span-3" data-testid="close-short">
          {t.cash.willBeShort(`${formatMinor(short, exponent)} ${currency}`)}
        </p>
      )}
      {problem && (
        <div className="md:col-span-3">
          <Alert>{problem}</Alert>
        </div>
      )}
      {close.data && !close.data.ok && (
        <div className="md:col-span-3">
          <Alert>{describe(close.data.error)}</Alert>
        </div>
      )}
    </form>
  );
}
