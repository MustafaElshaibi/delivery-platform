import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import {
  Actor,
  Field,
  MarketSelect,
  Money,
  ReportState,
  StatusBadge,
  useFinReport,
} from '../../components/finance';
import {
  CashRefundActions,
  OrderRef,
  RefundNotices,
  RefundStateBadge,
  RequestDecisions,
  RequestStatusBadge,
  When,
} from '../../components/refunds';
import { Button, Card, TextField } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import {
  CASH_REFUND_STATUSES,
  hasRetry,
  LIST_LIMIT,
  refundState,
  REQUEST_STATUSES,
  type Viewer,
} from '../../lib/refunds';
import {
  type CashRefund,
  type RefundRequest,
  rfCashRefunds,
  rfRequests,
} from '../../server/refunds.functions';

/**
 * Refund proposals and cash refunds (T-WEB-010). Deciding a proposal and paying a cash refund
 * each need their own permission and, where the API says so, a second person.
 */
export const Route = createFileRoute('/_authed/finance/refunds')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    orderId: z.uuid().optional(),
    requestStatus: z.enum(REQUEST_STATUSES).optional(),
    cashStatus: z.enum(CASH_REFUND_STATUSES).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'payments.read')) throw redirect({ to: '/' });
  },
  component: RefundsPage,
});

function RefundsPage() {
  const t = useT();
  const { marketId, orderId, requestStatus, cashStatus } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const requestsFn = useServerFn(rfRequests);
  const cashFn = useServerFn(rfCashRefunds);
  const requests = useFinReport(
    ['refund-requests', requestStatus, orderId],
    () =>
      requestsFn({
        data: {
          ...(requestStatus ? { status: requestStatus } : {}),
          ...(orderId ? { orderId } : {}),
        },
      }),
    true,
  );
  const cash = useFinReport(
    ['cash-refunds', marketId, cashStatus],
    () =>
      cashFn({
        data: {
          ...(marketId ? { marketId } : {}),
          ...(cashStatus ? { status: cashStatus } : {}),
        },
      }),
    true,
  );
  const setSearch = (next: Partial<ReturnType<typeof Route.useSearch>>) =>
    void navigate({ search: { marketId, orderId, requestStatus, cashStatus, ...next } });
  // The cash list has no order filter in the API: the listed ones are narrowed here.
  const cashRows = (cash.data ?? []).filter((r) => !orderId || r.orderId === orderId);
  const cashByRefund = new Map((cash.data ?? []).map((r) => [r.refundId, r]));

  return (
    <RefundNotices>
      <div className="space-y-5">
        <p className="max-w-3xl text-sm text-slate-600">{t.refunds.page.intro}</p>
        <Card>
          <div className="grid gap-3 sm:grid-cols-2">
            <MarketSelect
              value={marketId}
              optional={t.refunds.common.allMarkets}
              onChange={(id) => setSearch({ marketId: id })}
            />
            <OrderFilter
              key={orderId ?? ''}
              value={orderId}
              onChange={(id) => setSearch({ orderId: id })}
            />
          </div>
        </Card>

        <Card title={t.refunds.page.requestsTitle}>
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <StatusFilter
              testId="request-status-filter"
              value={requestStatus}
              options={REQUEST_STATUSES.map((s) => [s, t.refunds.requestStatus[s] ?? s])}
              onChange={(s) => setSearch({ requestStatus: s as typeof requestStatus })}
            />
            <p className="text-xs text-slate-500">{t.refunds.page.requestsMarketNote}</p>
          </div>
          <ReportState report={requests} />
          {requests.data && (
            <>
              {requests.data.length === 0 && (
                <p className="text-sm text-slate-500">{t.refunds.page.requestsEmpty}</p>
              )}
              <ul className="divide-y divide-slate-100" data-testid="refund-requests">
                {requests.data.map((r) => (
                  <RequestRow
                    key={r.id}
                    request={r}
                    refund={r.refundId ? cashByRefund.get(r.refundId) : undefined}
                    viewer={profile}
                  />
                ))}
              </ul>
              <Truncated count={requests.data.length} />
            </>
          )}
        </Card>

        <Card title={t.refunds.page.cashTitle}>
          <div className="mb-3">
            <StatusFilter
              testId="cash-status-filter"
              value={cashStatus}
              options={CASH_REFUND_STATUSES.map((s) => [
                s,
                t.refunds.state[refundState(s, 'CASH')],
              ])}
              onChange={(s) => setSearch({ cashStatus: s as typeof cashStatus })}
            />
          </div>
          <ReportState report={cash} />
          {cash.data && (
            <>
              {cashRows.length === 0 && (
                <p className="text-sm text-slate-500">{t.refunds.page.cashEmpty}</p>
              )}
              <ul className="divide-y divide-slate-100" data-testid="cash-refunds">
                {cashRows.map((r) => (
                  <CashRow
                    key={r.refundId}
                    refund={r}
                    viewer={profile}
                    retried={hasRetry(r.refundId, cash.data ?? [], requests.data ?? [])}
                  />
                ))}
              </ul>
              <Truncated count={cash.data.length} />
            </>
          )}
        </Card>
        <p className="text-sm">
          <Link to="/finance/payment-cases" className="underline">
            {t.refunds.links.cases}
          </Link>
        </p>
      </div>
    </RefundNotices>
  );
}

function RequestRow({
  request: r,
  refund,
  viewer,
}: {
  request: RefundRequest;
  /** The cash refund an approval created, when it is in the loaded list. */
  refund: CashRefund | undefined;
  viewer: Viewer;
}) {
  const t = useT();
  return (
    <li className="space-y-2 py-4" data-testid={`request-${r.id}`} data-order={r.orderId}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-semibold">
          <Money minor={r.amountMinor} currency={r.currency} />
        </span>
        <span>{t.refunds.method[r.method] ?? r.method}</span>
        <RequestStatusBadge status={r.status} />
        {r.status === 'APPROVED' && refund && (
          <RefundStateBadge status={refund.status} method="CASH" />
        )}
        <span>
          {t.refunds.common.order}: <OrderRef orderId={r.orderId} viewer={viewer} />
        </span>
      </div>
      <p className="text-sm">
        {t.refunds.reason[r.reasonCode] ?? r.reasonCode} · <bdi>“{r.note}”</bdi>
      </p>
      <p className="text-xs text-slate-600">
        {t.refunds.common.proposedBy} <Actor id={r.proposedBy} viewerId={viewer.id} /> ·{' '}
        <When at={r.proposedAt} />
        {r.decidedAt && (
          <>
            {' · '}
            {t.refunds.common.decidedBy} <Actor id={r.decidedBy} viewerId={viewer.id} /> ·{' '}
            <When at={r.decidedAt} />
          </>
        )}
        {r.decisionNote && (
          <>
            {' · '}
            <bdi>“{r.decisionNote}”</bdi>
          </>
        )}
      </p>
      {r.status === 'APPROVED' && (
        <p className="text-xs text-slate-500">
          {r.method === 'CASH' ? t.refunds.page.seeCashRefunds : t.refunds.page.onlineOutcome}
        </p>
      )}
      <RequestDecisions request={r} viewer={viewer} />
    </li>
  );
}

function CashRow({
  refund: r,
  viewer,
  retried,
}: {
  refund: CashRefund;
  viewer: Viewer;
  retried: boolean;
}) {
  const t = useT();
  const d = r.disbursement;
  return (
    <li className="space-y-2 py-4" data-testid={`cash-refund-${r.refundId}`} data-order={r.orderId}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-semibold">
          <Money minor={r.amountMinor} currency={r.currency} />
        </span>
        {r.cashHandoverMinor !== r.amountMinor && !d && (
          <span className="text-slate-600">
            {t.refunds.cash.handover}: <Money minor={r.cashHandoverMinor} currency={r.currency} />
          </span>
        )}
        <RefundStateBadge status={r.status} method="CASH" />
        <span>
          {t.refunds.common.order}: <OrderRef orderId={r.orderId} viewer={viewer} />
        </span>
        <When at={r.createdAt} />
      </div>
      {d && (
        <dl className="grid gap-2 sm:grid-cols-4">
          <Field label={t.refunds.cash.channel}>{t.refunds.channel[d.channel] ?? d.channel}</Field>
          <Field label={t.refunds.cash.paid}>
            <Money minor={d.paidMinor} currency={d.currency} />
            {d.roundingMinor !== '0' && (
              <span className="block text-xs text-slate-500">
                {t.refunds.cash.rounding}: <Money minor={d.roundingMinor} currency={d.currency} />
              </span>
            )}
          </Field>
          <Field label={t.refunds.cash.recordedBy}>
            <Actor id={d.recordedBy} viewerId={viewer.id} /> · <When at={d.recordedAt} />
          </Field>
          <Field label={t.refunds.common.status}>
            <StatusBadge
              status={d.status}
              label={t.refunds.disbursementStatus[d.status] ?? d.status}
            />
            {d.confirmedBy && (
              <span className="block text-xs">
                <Actor id={d.confirmedBy} viewerId={viewer.id} />
              </span>
            )}
            {d.rejectionReason && (
              <span className="block text-xs text-red-700">
                {t.refunds.cash.rejectionReason}: <bdi>{d.rejectionReason}</bdi>
              </span>
            )}
          </Field>
        </dl>
      )}
      <CashRefundActions refund={r} viewer={viewer} retried={retried} />
    </li>
  );
}

function OrderFilter({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState(value ?? '');
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const id = typed.trim().toLowerCase();
        if (id && !z.uuid().safeParse(id).success) return setInvalid(true);
        setInvalid(false);
        onChange(id || undefined);
      }}
    >
      <div className="grow">
        <TextField
          label={t.refunds.page.orderFilter}
          dir="ltr"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          errors={invalid ? [t.refunds.page.orderFilterInvalid] : []}
        />
      </div>
      <Button type="submit" variant="ghost">
        {t.refunds.page.applyFilter}
      </Button>
      {value && (
        <Button type="button" variant="ghost" onClick={() => onChange(undefined)}>
          {t.refunds.page.clearFilter}
        </Button>
      )}
    </form>
  );
}

function StatusFilter({
  value,
  options,
  onChange,
  testId,
}: {
  value: string | undefined;
  options: (readonly [string, string])[];
  onChange: (value: string | undefined) => void;
  testId: string;
}) {
  const t = useT();
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{t.refunds.common.status}</span>
      <select
        className="rounded-md border border-slate-300 px-3 py-2"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || undefined)}
        data-testid={testId}
      >
        <option value="">{t.refunds.common.allStatuses}</option>
        {options.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The API returns at most 200 rows and no cursor: say so when the list may be cut. */
function Truncated({ count }: { count: number }) {
  const t = useT();
  if (count < LIST_LIMIT) return null;
  return <p className="mt-2 text-xs text-amber-700">{t.refunds.common.onlyNewest(LIST_LIMIT)}</p>;
}
