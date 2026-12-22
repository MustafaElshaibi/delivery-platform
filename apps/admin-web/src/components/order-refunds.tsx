import type { components } from '@dp/api-client';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode } from 'react';
import { useT } from '../i18n/i18n';
import { hasPermission } from '../lib/permissions';
import { orderRefundState, proposalOffer, refundTone, type Viewer } from '../lib/refunds';
import { rfCases, rfCashRefunds, rfRequests } from '../server/refunds.functions';
import { Money, ReportState, StatusBadge, useFinReport } from './finance';
import {
  ProposeRefundForm,
  RefundNotices,
  RefundStateBadge,
  RequestStatusBadge,
  When,
} from './refunds';
import { Card } from './ui';

type Order = components['schemas']['StaffOrderDto'];

/**
 * The refunds of one order (T-WEB-016): what was proposed and paid, open payment cases, and the
 * proposal the order's payment allows. Deciding and paying happen under Finance, Refunds.
 */
export function OrderRefunds({ order, viewer }: { order: Order; viewer: Viewer }) {
  const t = useT();
  const reads = hasPermission(viewer, 'payments.read');
  const proposes = hasPermission(viewer, 'refunds.propose');
  if (!reads && !proposes) return null;
  const offer = proposalOffer(order);
  const state = orderRefundState(order.customerStatus);
  const money = (minor: string) => (
    <Money minor={minor} currency={order.currency} exponent={order.currencyExponent} />
  );
  return (
    <RefundNotices>
      <Card title={t.refunds.card.title}>
        <div className="space-y-4 text-sm" data-testid="order-refunds">
          {state && (
            <p data-testid="order-refund-state" data-refund-state={state}>
              {t.refunds.card.orderState}:{' '}
              <StatusBadge status={refundTone(state)} label={t.refunds.state[state]} />
            </p>
          )}
          {reads && <Proposals order={order} money={money} />}
          {reads && order.payment?.method === 'CASH' && <CashList order={order} money={money} />}
          {reads && order.payment?.method === 'ONLINE' && (
            <>
              <CaseList order={order} />
              <p className="text-xs text-slate-500">{t.refunds.card.notListed}</p>
            </>
          )}
          {reads && (
            <p>
              <Link to="/finance/refunds" search={{ orderId: order.id }} className="underline">
                {t.refunds.card.openRefunds}
              </Link>
            </p>
          )}
          {proposes &&
            (offer.kind === 'NONE' ? (
              <p className="text-slate-600" data-testid="refund-not-offered">
                {t.refunds.card.offer[offer.why]}
              </p>
            ) : (
              <div className="space-y-2" data-testid="refund-offer">
                {offer.kind === 'CASH' && (
                  <p className="text-xs text-slate-600">{t.refunds.card.cashHelp}</p>
                )}
                <p className="text-xs text-slate-600">{t.refunds.card.noMaximum}</p>
                <ProposeRefundForm
                  method={offer.kind === 'CASH' ? 'CASH' : 'PROVIDER'}
                  orderId={order.id}
                  currency={order.currency}
                  exponent={order.currencyExponent}
                />
              </div>
            ))}
        </div>
      </Card>
    </RefundNotices>
  );
}

function Proposals({ order, money }: { order: Order; money: (minor: string) => ReactNode }) {
  const t = useT();
  const requestsFn = useServerFn(rfRequests);
  const requests = useFinReport(
    ['refund-requests', undefined, order.id],
    () => requestsFn({ data: { orderId: order.id } }),
    true,
  );
  return (
    <section>
      <h3 className="mb-1 font-semibold">{t.refunds.card.proposals}</h3>
      <ReportState report={requests} />
      {requests.data?.length === 0 && (
        <p className="text-slate-500">{t.refunds.card.noProposals}</p>
      )}
      <ul className="divide-y divide-slate-100" data-testid="order-refund-requests">
        {requests.data?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            {money(r.amountMinor)}
            <span>{t.refunds.method[r.method] ?? r.method}</span>
            <span>{t.refunds.reason[r.reasonCode] ?? r.reasonCode}</span>
            <RequestStatusBadge status={r.status} />
            <When at={r.proposedAt} />
            {r.status === 'APPROVED' && r.method === 'PROVIDER' && (
              <span className="w-full text-xs text-slate-500">{t.refunds.page.onlineOutcome}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function CashList({ order, money }: { order: Order; money: (minor: string) => ReactNode }) {
  const t = useT();
  const cashFn = useServerFn(rfCashRefunds);
  const cash = useFinReport(
    ['cash-refunds', order.marketId, undefined],
    () => cashFn({ data: { marketId: order.marketId } }),
    true,
  );
  // The API has no order filter for this list (the newest 200 of the market).
  const rows = (cash.data ?? []).filter((r) => r.orderId === order.id);
  return (
    <section>
      <h3 className="mb-1 font-semibold">{t.refunds.card.cashRefunds}</h3>
      <ReportState report={cash} />
      {cash.data && rows.length === 0 && (
        <p className="text-slate-500">{t.refunds.card.noCashRefunds}</p>
      )}
      <ul className="divide-y divide-slate-100" data-testid="order-cash-refunds">
        {rows.map((r) => (
          <li key={r.refundId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            {money(r.amountMinor)}
            <RefundStateBadge status={r.status} method="CASH" />
            {r.disbursement && (
              <span className="text-slate-600">
                {t.refunds.disbursementStatus[r.disbursement.status] ?? r.disbursement.status}
              </span>
            )}
            <When at={r.createdAt} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function CaseList({ order }: { order: Order }) {
  const t = useT();
  const casesFn = useServerFn(rfCases);
  const cases = useFinReport(
    ['payment-cases', order.marketId, undefined, undefined],
    () => casesFn({ data: { marketId: order.marketId } }),
    true,
  );
  const rows = (cases.data ?? []).filter((c) => c.orderId === order.id);
  return (
    <section>
      <h3 className="mb-1 font-semibold">{t.refunds.card.cases}</h3>
      <ReportState report={cases} />
      {cases.data && rows.length === 0 && (
        <p className="text-slate-500">{t.refunds.card.noCases}</p>
      )}
      <ul className="divide-y divide-slate-100" data-testid="order-payment-cases">
        {rows.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <Link
              to="/finance/payment-cases/$caseId"
              params={{ caseId: c.id }}
              className="underline"
            >
              {t.refunds.cases.kind[c.kind] ?? c.kind}
            </Link>
            <StatusBadge status={c.status} label={t.refunds.cases.status[c.status] ?? c.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
