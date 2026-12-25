import type { components } from '@dp/api-client';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode } from 'react';
import { useT } from '../i18n/i18n';
import { hasPermission } from '../lib/permissions';
import {
  ALLOCATION_FIELDS,
  cardOffer,
  orderRefundState,
  refundTone,
  type Viewer,
} from '../lib/refunds';
import { calledATip } from '../lib/cash-answers';
import {
  type OrderRefundsView,
  rfCases,
  rfOrderRefunds,
  rfRequests,
} from '../server/refunds.functions';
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
 * The refunds of one order (T-WEB-016): every refund, what was proposed, open payment cases, and a
 * proposal while the API says something can still be refunded. Deciding and paying happen under
 * Finance, Refunds.
 */
export function OrderRefunds({ order, viewer }: { order: Order; viewer: Viewer }) {
  const t = useT();
  const refundsFn = useServerFn(rfOrderRefunds);
  const reads = hasPermission(viewer, 'payments.read');
  const proposes = hasPermission(viewer, 'refunds.propose');
  const refunds = useFinReport(
    ['order-refunds', order.id],
    () => refundsFn({ data: { orderId: order.id } }),
    reads,
  );
  // Every role that may propose may also read payments.
  if (!reads) return null;
  const view = refunds.data;
  const offer = view ? cardOffer(view, order) : null;
  const state = orderRefundState(order.customerStatus);
  const money = (minor: string) => (
    <Money minor={minor} currency={order.currency} exponent={order.currencyExponent} />
  );
  return (
    <RefundNotices>
      <Card title={t.refunds.card.title}>
        <div className="space-y-4 ws-body-sm" data-testid="order-refunds">
          {state && (
            <p data-testid="order-refund-state" data-refund-state={state}>
              {t.refunds.card.orderState}:{' '}
              <StatusBadge status={refundTone(state)} label={t.refunds.state[state]} />
            </p>
          )}
          <ReportState report={refunds} />
          {view && <RefundList view={view} money={money} />}
          {view?.lineSuggestions?.length ? (
            <LineSuggestions order={order} view={view} money={money} />
          ) : null}
          <Proposals order={order} money={money} />
          {order.payment?.method === 'ONLINE' && <CaseList order={order} />}
          <p>
            <Link to="/finance/refunds" search={{ orderId: order.id }} className="link">
              {t.refunds.card.openRefunds}
            </Link>
          </p>
          {view?.refundableMinor && (
            <div data-testid="refundable">
              <p className="font-semibold">
                {t.refunds.card.refundable}: {money(view.refundableMinor)}
              </p>
              <p className="ws-caption text-text-muted">{t.refunds.card.refundableHelp}</p>
            </div>
          )}
          {calledATip(order) && (
            <p className="font-semibold" data-testid="refund-tip-said">
              {t.cashAnswers.tipSaid}
            </p>
          )}
          {proposes &&
            offer &&
            (offer.kind === 'NONE' ? (
              <p className="text-text-muted" data-testid="refund-not-offered">
                {t.refunds.card.offer[offer.why]}
              </p>
            ) : (
              <div className="space-y-2" data-testid="refund-offer">
                {offer.kind === 'CASH' && (
                  <p className="ws-caption text-text-muted">{t.refunds.card.cashHelp}</p>
                )}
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

function RefundList({
  view,
  money,
}: {
  view: OrderRefundsView;
  money: (minor: string) => ReactNode;
}) {
  const t = useT();
  return (
    <section>
      <h3 className="mb-1 font-semibold">{t.refunds.card.refunds}</h3>
      {view.refunds.length === 0 && <p className="text-text-muted">{t.refunds.card.noRefunds}</p>}
      <ul className="divide-y divide-border" data-testid="order-refunds-list">
        {view.refunds.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            {money(r.amountMinor)}
            <RefundStateBadge status={r.status} method={r.method} />
            <span>{t.refunds.method[r.method] ?? r.method}</span>
            <span>{t.refunds.origin[r.origin] ?? r.origin}</span>
            <span>{t.refunds.reason[r.reasonCode] ?? r.reasonCode}</span>
            {r.supersedesRefundId && <span>{t.refunds.card.retryOf}</span>}
            <When at={r.createdAt} />
            {r.settledAt && (
              <span className="text-text-muted">
                {t.refunds.card.settled}: <When at={r.settledAt} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The server's split of each discounted line (D-032 is open): shown, never applied by itself. */
function LineSuggestions({
  order,
  view,
  money,
}: {
  order: Order;
  view: OrderRefundsView;
  money: (minor: string) => ReactNode;
}) {
  const t = useT();
  return (
    <section data-testid="line-suggestions">
      <h3 className="mb-1 font-semibold">{t.promotions.suggestion.title}</h3>
      <p className="ws-caption text-text-muted">{t.promotions.suggestion.help}</p>
      <ul className="divide-y divide-border">
        {view.lineSuggestions!.map((s) => (
          <li key={s.orderItemId} className="space-y-1 py-2">
            <p>
              {s.quantity} ×{' '}
              <bdi>
                {order.items.find((i) => i.orderItemId === s.orderItemId)?.productName ?? ''}
              </bdi>
              : {money(s.refundMinor)}
            </p>
            <dl className="flex flex-wrap gap-x-4 ws-caption text-text-muted">
              {ALLOCATION_FIELDS.map((field) => (
                <div key={field} className="flex gap-1">
                  <dt>{t.refunds.decide.allocation[field]}:</dt>
                  <dd>{money(s.allocation[field])}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </section>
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
      {requests.data?.items.length === 0 && (
        <p className="text-text-muted">{t.refunds.card.noProposals}</p>
      )}
      <ul className="divide-y divide-border" data-testid="order-refund-requests">
        {requests.data?.items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            {money(r.amountMinor)}
            <span>{t.refunds.method[r.method] ?? r.method}</span>
            <span>{t.refunds.reason[r.reasonCode] ?? r.reasonCode}</span>
            <RequestStatusBadge status={r.status} />
            <When at={r.proposedAt} />
            {r.status === 'APPROVED' && r.method === 'PROVIDER' && (
              <span className="w-full ws-caption text-text-muted">
                {t.refunds.page.onlineOutcome}
              </span>
            )}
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
    ['payment-cases', order.id],
    () => casesFn({ data: { orderId: order.id } }),
    true,
  );
  const rows = cases.data?.items ?? [];
  return (
    <section>
      <h3 className="mb-1 font-semibold">{t.refunds.card.cases}</h3>
      <ReportState report={cases} />
      {cases.data && rows.length === 0 && (
        <p className="text-text-muted">{t.refunds.card.noCases}</p>
      )}
      <ul className="divide-y divide-border" data-testid="order-payment-cases">
        {rows.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <Link to="/finance/payment-cases/$caseId" params={{ caseId: c.id }} className="link">
              {t.refunds.cases.kind[c.kind] ?? c.kind}
            </Link>
            <StatusBadge status={c.status} label={t.refunds.cases.status[c.status] ?? c.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
