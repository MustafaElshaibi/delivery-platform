import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import { HandInAnswerTag, useDateTime } from '../../components/cash-hand-in';
import { Alert, Button, Card, Loading } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { orderRef } from '../../lib/delivery-labels';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { cashReceipt } from '../../server/cash-hand-ins.functions';

/** The printable receipt of one courier hand-in (T-SETTLEMENT-009). */
export const Route = createFileRoute('/_authed/cash-receipt')({
  validateSearch: z.object({ courierId: z.uuid(), id: z.uuid() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'courier_cash.read')) throw redirect({ to: '/' });
  },
  component: CashReceiptPage,
});

function CashReceiptPage() {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const when = useDateTime();
  const { courierId, id } = Route.useSearch();
  const receiptFn = useServerFn(cashReceipt);
  const receipt = useQuery({
    queryKey: ['admin-cash-receipt', courierId, id],
    queryFn: () => receiptFn({ data: { courierId, handoverId: id } }),
    staleTime: 0,
  });
  if (receipt.isPending) return <Loading shape="table">{t.common.loading}</Loading>;
  if (receipt.data && !receipt.data.ok) return <Alert>{describe(receipt.data.error)}</Alert>;
  if (!receipt.data?.ok) return null;
  const r = receipt.data.value;
  const text = t.handIns.receipt;
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, r.currencyExponent)} {r.currency}
    </bdi>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <Link to="/courier-cash" search={{ id: courierId }} className="link">
          {text.back}
        </Link>
        <Button disabled={!hydrated} onClick={() => window.print()}>
          {text.print}
        </Button>
      </div>
      <Card className="ws-receipt" data-testid="cash-receipt">
        <h1 className="ws-title-lg mb-4">{text.title}</h1>
        <dl className="grid gap-y-2 ws-body-sm sm:grid-cols-[14rem_1fr] print:grid-cols-[14rem_1fr]">
          <dt className="text-text-muted">{text.number}</dt>
          <dd className="font-semibold">
            <bdi dir="ltr">{r.receiptNumber}</bdi>
          </dd>
          <dt className="text-text-muted">{text.date}</dt>
          <dd>{when(r.createdAt)}</dd>
          <dt className="text-text-muted">{text.courier}</dt>
          <dd>{r.courierName}</dd>
          <dt className="text-text-muted">{text.receivedBy}</dt>
          <dd>{r.receivedByName}</dd>
          {/* Finance's notes are not on the paper the courier gets. */}
          <dt className="text-text-muted print:hidden">{text.financeNote}</dt>
          <dd className="print:hidden">{r.note ?? '—'}</dd>
        </dl>
        <div className="mt-4 overflow-x-auto">
          <table className="ws-table">
            <thead>
              <tr>
                <th>{t.handIns.order}</th>
                <th>{t.handIns.delivered}</th>
                <th className="ws-end">{t.handIns.collected}</th>
                <th className="ws-end">{text.covered}</th>
              </tr>
            </thead>
            <tbody>
              {r.orders.map((o) => (
                <tr key={o.paymentId}>
                  <td>
                    <bdi dir="ltr">{orderRef(o.orderNumber)}</bdi>
                  </td>
                  <td>{when(o.deliveredAt)}</td>
                  <td className="ws-end whitespace-nowrap">{money(o.collectedMinor)}</td>
                  <td className="ws-end whitespace-nowrap">{money(o.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-end font-semibold">
          {text.total}: <span data-testid="receipt-total">{money(r.amountMinor)}</span>
        </p>
        <div className="mt-10 grid grid-cols-2 gap-8 ws-body-sm">
          <p className="border-t border-border pt-2">{text.courierSignature}</p>
          <p className="border-t border-border pt-2">{text.receiverSignature}</p>
        </div>
        <div className="mt-6 space-y-1 ws-body-sm" data-testid="receipt-answer">
          <p className="flex flex-wrap items-center gap-2">
            {text.answer}:
            <HandInAnswerTag
              answer={r.answer?.answer ?? null}
              claimed={
                r.answer?.claimedMinor
                  ? `${formatMinor(r.answer.claimedMinor, r.currencyExponent)} ${r.currency}`
                  : null
              }
              asked={r.answerRequested}
              reviewed={r.review !== null}
            />
          </p>
          {r.answer && <p className="text-text-muted">{when(r.answer.answeredAt)}</p>}
          {r.answer?.note && (
            <p>
              {text.courierNote}: “{r.answer.note}”
            </p>
          )}
          {r.review && (
            <p className="print:hidden">
              {text.reviewNote(r.review.reviewedByName, r.review.note)}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
