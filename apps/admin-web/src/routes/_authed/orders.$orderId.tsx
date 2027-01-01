import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Loading,
  Notice,
  StatusTag,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { arrivalText } from '../../lib/arrival';
import { onStoreClock, windowText } from '../../lib/later';
import { orderRef } from '../../lib/delivery-labels';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  cancelOrder,
  getOrder,
  type ORDER_STATUSES,
  STAFF_CANCEL_REASONS,
} from '../../server/orders.functions';
import { CustodyCard } from '../../components/custody-card';
import { DeliveryMessages } from '../../components/delivery-messages';
import { OrderTickets } from '../../components/order-tickets';
import { OrderRefunds } from '../../components/order-refunds';
import { PlatformLegForm } from '../../components/platform-leg-form';
import { canGiveToPlatform } from '../../lib/delivery-leg';

/**
 * One order for staff (T-WEB-003): customer contact, items, payment, delivery, history and any
 * cancellation record. Opening it is audited by the API (D-023). Staff with orders.cancel can
 * cancel a cash order before pickup (T-ORDER-005, D-007); the API re-checks everything under lock.
 */
export const Route = createFileRoute('/_authed/orders/$orderId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'orders.read')) throw redirect({ to: '/' });
  },
  component: OrderPage,
});

type Order = components['schemas']['StaffOrderDto'];
type Reason = (typeof STAFF_CANCEL_REASONS)[number];
type OrderStatus = (typeof ORDER_STATUSES)[number];

const orderKey = (id: string) => ['admin-order', id];

function OrderPage() {
  const t = useT();
  const describe = useDescribeError();
  const { orderId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const getFn = useServerFn(getOrder);
  const order = useQuery({
    queryKey: orderKey(orderId),
    queryFn: () => getFn({ data: { orderId } }),
    staleTime: 0,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <BackLink to="/orders" label={t.orders.back} />
      {order.isPending && <Loading>{t.common.loading}</Loading>}
      {order.data && !order.data.ok && <Alert>{describe(order.data.error)}</Alert>}
      {order.data?.ok && (
        <>
          {notice && <Notice>{notice}</Notice>}
          {refusal && <Alert>{refusal}</Alert>}
          <OrderDetail order={order.data.value} />
          {order.data.value.delivery &&
            hasPermission(profile, 'deliveries.manage') &&
            canGiveToPlatform(order.data.value.delivery) && (
              <div className="ws-body-sm">
                <PlatformLegForm
                  deliveryId={order.data.value.delivery.deliveryId}
                  orderNumber={order.data.value.orderNumber}
                  version={order.data.value.delivery.version}
                  onResult={(result) => {
                    setNotice(result.ok ? result.message : null);
                    setRefusal(result.ok ? null : result.message);
                  }}
                  onChanged={() => order.refetch()}
                />
              </div>
            )}
          {order.data.value.delivery && hasPermission(profile, 'deliveries.manage') && (
            <CustodyCard
              order={order.data.value}
              onMoved={async (message) => {
                setNotice(message);
                await order.refetch();
              }}
            />
          )}
          {order.data.value.delivery && hasPermission(profile, 'deliveries.manage') && (
            <DeliveryMessages deliveryId={order.data.value.delivery.deliveryId} />
          )}
          {order.data.value.cancellation && <CancellationCard order={order.data.value} />}
          {hasPermission(profile, 'orders.cancel') &&
            !order.data.value.cancellation &&
            order.data.value.canCancel && (
              <CancelForm order={order.data.value} onCancelled={setNotice} />
            )}
          <OrderRefunds order={order.data.value} viewer={profile} />
          {hasPermission(profile, 'support.read') && (
            <OrderTickets
              orderId={orderId}
              customerId={order.data.value.customerId}
              canManage={hasPermission(profile, 'support.manage')}
            />
          )}
        </>
      )}
    </div>
  );
}

function OrderDetail({ order }: { order: Order }) {
  const t = useT();
  const locale = useLocale();
  const money = (minor: string) =>
    `${formatMinor(minor, order.currencyExponent)} ${order.currency}`;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'short', timeStyle: 'short' }).format(
      new Date(iso),
    );
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-4">
        <h1 className="ws-title-lg" dir="ltr">
          {orderRef(order.orderNumber)}
        </h1>
        <span data-status={order.status} data-testid="order-status">
          <StatusTag status={order.status}>
            {t.orders.status[order.status] ?? order.status}
          </StatusTag>
        </span>
        <bdi className="text-text-muted">{order.storeName}</bdi>
      </div>
      {order.deliveryWindow && (
        <dl
          className="rounded-card bg-surface-sunken px-4 py-3 ws-body-sm"
          data-testid="later-window"
        >
          <div>
            <dt className="inline font-medium">{t.later.deliveryWindow}: </dt>
            <dd className="inline">
              {windowText(t.later, order.deliveryWindow, intlLocale(locale))}
            </dd>
          </div>
          {order.cancellationDeadline && (
            <div>
              <dt className="inline font-medium">{t.later.cancelUntil}: </dt>
              <dd className="inline">
                {onStoreClock(
                  String(order.cancellationDeadline),
                  order.deliveryWindow,
                  intlLocale(locale),
                )}
              </dd>
            </div>
          )}
        </dl>
      )}
      {order.arrival && (
        <p
          className={`rounded-card bg-surface-sunken px-4 py-3 ws-body-sm ${order.arrival.isLate ? 'font-semibold text-danger' : ''}`}
          data-testid="arrival"
        >
          {arrivalText(t.orders.arrival, order.arrival, undefined, intlLocale(locale))}
        </p>
      )}
      <div className="grid gap-6 md:grid-cols-2">
        <Card title={t.orders.customer}>
          <dl className="space-y-1 ws-body-sm">
            <div>
              <dt className="inline font-medium">{t.orders.contact}: </dt>
              <dd className="inline">
                <bdi>{order.address.contactName ?? '—'}</bdi>{' '}
                <a
                  href={`tel:${order.address.contactPhone}`}
                  className="link"
                  dir="ltr"
                  data-testid="contact-phone"
                >
                  {order.address.contactPhone}
                </a>
              </dd>
            </div>
            <div>
              <dt className="inline font-medium">{t.orders.address}: </dt>
              <dd className="inline">
                <bdi>
                  {order.address.label} · {order.address.details}
                </bdi>
              </dd>
            </div>
            {order.address.deliveryInstructions.length > 0 && (
              <div data-testid="delivery-instructions">
                <dt className="inline font-medium">{t.orders.deliveryInstructionsLabel}: </dt>
                <dd className="inline">
                  {order.address.deliveryInstructions
                    .map((code) => t.orders.deliveryInstructions[code])
                    .join(' · ')}
                </dd>
              </div>
            )}
            {order.address.courierNotes && (
              <div>
                <dt className="inline font-medium">{t.orders.courierNotes}: </dt>
                <dd className="inline">
                  <bdi>{order.address.courierNotes}</bdi>
                </dd>
              </div>
            )}
          </dl>
        </Card>
        <Card title={t.orders.delivery}>
          {order.delivery ? (
            <dl className="space-y-1 ws-body-sm">
              <div data-status={order.delivery.status} data-testid="delivery-status">
                <StatusTag status={order.delivery.status}>
                  {t.orders.deliveryStatus[order.delivery.status] ?? order.delivery.status}
                </StatusTag>
              </div>
              <div data-testid="delivery-leg" data-leg={order.delivery.leg}>
                <dt className="inline font-medium">{t.merchantCouriers.legLabel}: </dt>
                <dd className="inline">
                  {t.merchantCouriers.leg[order.delivery.leg] ?? order.delivery.leg}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium">{t.orders.courier}: </dt>
                <dd className="inline font-mono" dir="ltr">
                  {order.delivery.courierId ? (
                    <CourierLink courierId={order.delivery.courierId} />
                  ) : (
                    t.orders.noCourier
                  )}
                </dd>
              </div>
              {order.delivery.pinRequired && <div>{t.orders.pinRequired}</div>}
            </dl>
          ) : (
            <p className="ws-body-sm text-text-muted">{t.orders.noDelivery}</p>
          )}
        </Card>
      </div>
      <Card title={t.orders.items}>
        <ul className="divide-y divide-border ws-body-sm">
          {order.items.map((i, n) => (
            <li key={n} className="flex justify-between py-2">
              <bdi>
                {i.quantity} × {i.productName}
                {i.variantName ? ` · ${i.variantName}` : ''}
              </bdi>
              <span dir="ltr">{money(i.lineTotalMinor)}</span>
            </li>
          ))}
        </ul>
        {order.discount && (
          <dl className="mt-3 space-y-1 border-t border-border pt-3 ws-body-sm">
            <div className="flex justify-between">
              <dt>{t.promotions.order.items}</dt>
              <dd dir="ltr">{money(order.totals.itemsSubtotalMinor)}</dd>
            </div>
            <div className="flex justify-between" data-testid="order-discount">
              <dt>
                <bdi>
                  {t.promotions.order.discount(
                    locale === 'ar'
                      ? (order.discount.labelAr ?? order.discount.label)
                      : order.discount.label,
                  )}
                </bdi>
                {order.discountFunding &&
                  ` (${t.promotions.order.paidBy[order.discountFunding] ?? order.discountFunding})`}
              </dt>
              <dd dir="ltr">−{money(order.discount.amountMinor)}</dd>
            </div>
            <div className="flex justify-between">
              <dt>{t.promotions.order.delivery}</dt>
              <dd dir="ltr">{money(order.totals.deliveryFeeMinor)}</dd>
            </div>
          </dl>
        )}
        <div className="mt-3 flex justify-between border-t border-border pt-3 font-semibold">
          <span>{t.orders.total}</span>
          <span dir="ltr">{money(order.totals.payableMinor)}</span>
        </div>
        {order.payment && (
          <p className="mt-2 ws-body-sm text-text-muted" data-testid="payment-status">
            {t.orders.payment}:{' '}
            {t.orders.paymentStatus[order.payment.status] ?? order.payment.status}
          </p>
        )}
        {order.cashCheck && (
          <p className="ws-body-sm text-text-muted" data-testid="order-cash-check">
            {t.cashAnswers.recorded}: <bdi dir="ltr">{money(order.cashCheck.recordedMinor)}</bdi>
            {order.cashCheck.answer &&
              ` · ${t.cashAnswers.answer[order.cashCheck.answer] ?? order.cashCheck.answer}`}
            {order.cashCheck.customerAmountMinor !== null && (
              <>
                {' · '}
                {t.cashAnswers.says}:{' '}
                <bdi dir="ltr">{money(order.cashCheck.customerAmountMinor)}</bdi>
              </>
            )}
          </p>
        )}
      </Card>
      <Card title={t.orders.history}>
        <ol className="space-y-1 ws-body-sm">
          {order.history.map((h, n) => (
            <li key={n}>
              <span className="text-text-muted">{when(h.createdAt as string)}</span> ·{' '}
              {t.orders.status[h.toStatus] ?? h.toStatus} ·{' '}
              {t.orders.actor[h.actorType] ?? h.actorType}
              {h.reasonCode ? ` · ${t.orders.reason[h.reasonCode] ?? h.reasonCode}` : ''}
              {h.note ? (
                <>
                  {' · '}
                  <bdi>“{h.note}”</bdi>
                </>
              ) : null}
            </li>
          ))}
        </ol>
      </Card>
    </>
  );
}

/** The code people read out, leading to the courier's page for staff who may open it. */
function CourierLink({ courierId }: { courierId: string }) {
  const { profile } = Route.useRouteContext();
  const code = `#${courierId.replace(/-/g, '').slice(-6).toUpperCase()}`;
  return hasPermission(profile, 'deliveries.manage') &&
    hasPermission(profile, 'courier_cash.read') ? (
    <Link to="/courier-directory/$courierId" params={{ courierId }} className="link">
      {code}
    </Link>
  ) : (
    code
  );
}

function CancellationCard({ order }: { order: Order }) {
  const t = useT();
  const c = order.cancellation!;
  return (
    <Card title={t.orders.cancellation}>
      <ul className="space-y-1 ws-body-sm" data-testid="cancellation">
        <li>
          {t.orders.reason[c.reasonCode] ?? c.reasonCode} · <bdi>“{c.note}”</bdi>
        </li>
        <li>{t.orders.disposition[c.inventoryDisposition] ?? c.inventoryDisposition}</li>
        <li data-testid="payment-consequence">
          {t.orders.paymentConsequence[c.paymentConsequence] ?? c.paymentConsequence}
        </li>
        <li>
          {t.orders.responsible}: {t.orders.party[c.responsibleParty] ?? c.responsibleParty}
        </li>
        {c.compensationReview && <li className="text-warning">{t.orders.compensationReview}</li>}
      </ul>
    </Card>
  );
}

function CancelForm({ order, onCancelled }: { order: Order; onCancelled: (m: string) => void }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const cancelFn = useServerFn(cancelOrder);
  // One key per form: a retry of the same click replays the first result.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [reasonCode, setReasonCode] = useState<Reason | ''>('');
  const [note, setNote] = useState('');
  const [inventory, setInventory] = useState<'RELEASE' | 'WRITE_OFF' | ''>(
    order.inventoryChoiceNeeded ? '' : 'RELEASE',
  );
  const cancel = useMutation({
    mutationFn: () =>
      cancelFn({
        data: {
          orderId: order.id,
          idempotencyKey,
          reasonCode: reasonCode as Reason,
          note,
          inventory: inventory as 'RELEASE' | 'WRITE_OFF',
          // The status this page showed: a different current status is a 409 (reload).
          expectedStatus: order.status as OrderStatus,
        },
      }),
    onSuccess: async (result) => {
      if (result.ok) onCancelled(t.orders.cancelled(orderRef(order.orderNumber)));
      await queryClient.invalidateQueries({ queryKey: orderKey(order.id) });
      await queryClient.invalidateQueries({ queryKey: ['admin-orders'] });
    },
  });
  const ready = reasonCode !== '' && note.trim().length >= 3 && inventory !== '';
  return (
    <Card title={t.orders.cancelTitle}>
      <form
        className="space-y-3 ws-body-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          cancel.mutate();
        }}
      >
        <p className="text-text-muted">{t.orders.cancelHelp}</p>
        <label className="ws-field">
          <span className="ws-field__label">{t.orders.reasonLabel}</span>
          <select
            className="ws-input"
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value as Reason | '')}
            data-testid="cancel-reason"
          >
            <option value="">{t.orders.choose}</option>
            {STAFF_CANCEL_REASONS.map((r) => (
              <option key={r} value={r}>
                {t.orders.reason[r] ?? r}
              </option>
            ))}
          </select>
        </label>
        <TextField
          label={t.orders.noteLabel}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <fieldset>
          <legend className="ws-field__label">{t.orders.inventoryLabel}</legend>
          {order.inventoryChoiceNeeded ? (
            <div className="space-y-1">
              {(['RELEASE', 'WRITE_OFF'] as const).map((choice) => (
                <label key={choice} className="ws-choice">
                  <input
                    type="radio"
                    name="inventory"
                    value={choice}
                    checked={inventory === choice}
                    onChange={() => setInventory(choice)}
                  />
                  {choice === 'RELEASE' ? t.orders.release : t.orders.writeOff}
                </label>
              ))}
            </div>
          ) : (
            <p className="text-text-muted">{t.orders.releaseOnly}</p>
          )}
        </fieldset>
        {cancel.data && !cancel.data.ok && <Alert>{describe(cancel.data.error)}</Alert>}
        <Button
          type="submit"
          variant="danger"
          disabled={!hydrated || cancel.isPending || !ready}
          data-testid="cancel-order"
        >
          {t.orders.cancel}
        </Button>
      </form>
    </Card>
  );
}
