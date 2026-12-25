import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useFormatDate } from '../../components/directory';
import { Alert, Badge, Card, Loading, StatusTag } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { formatAge } from '../../lib/delivery-labels';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { orderRef } from '../../lib/delivery-labels';
import { courierProfile } from '../../server/directory.functions';
import { courierCash, policyView } from '../../server/policies.functions';

export const Route = createFileRoute('/_authed/courier-directory/$courierId')({
  beforeLoad: ({ context }) => {
    if (
      !hasPermission(context.profile, 'deliveries.manage') ||
      !hasPermission(context.profile, 'courier_cash.read')
    ) {
      throw redirect({ to: '/' });
    }
  },
  component: CourierProfilePage,
});

function CourierProfilePage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const formatDate = useFormatDate();
  const { courierId } = Route.useParams();
  const profileFn = useServerFn(courierProfile);
  const profile = useQuery({
    queryKey: ['courier-profile', courierId],
    queryFn: () => profileFn({ data: { courierId } }),
    staleTime: 0,
  });

  if (!profile.data) return <Loading>{t.common.loading}</Loading>;
  if (!profile.data.ok) return <Alert>{describe(profile.data.error)}</Alert>;
  const c = profile.data.value;
  const delivery = (d: (typeof c.recentDeliveries)[number]) => (
    <>
      <Link to="/orders/$orderId" params={{ orderId: d.orderId }} className="link">
        <bdi dir="ltr">{orderRef(d.orderNumber)}</bdi>
      </Link>
      <span>{d.storeName}</span>
      <span data-status={d.status}>
        <StatusTag status={d.status}>{t.orders.deliveryStatus[d.status] ?? d.status}</StatusTag>
      </span>
      <span className="ms-auto ws-caption text-text-muted">{formatDate(String(d.createdAt))}</span>
    </>
  );

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{c.displayName || t.couriers.unnamed}</h1>
      <Card>
        <p className="flex flex-wrap items-center gap-3 ws-body-sm">
          <bdi dir="ltr" className="font-mono">
            {c.phone ?? '—'}
          </bdi>
          <span>{locale === 'ar' ? c.cityNameAr : c.cityNameEn}</span>
          <span>{t.vehicle[c.vehicleType] ?? c.vehicleType}</span>
          <span data-status={c.status}>
            <StatusTag status={c.status}>{t.courierStatus[c.status] ?? c.status}</StatusTag>
          </span>
          <Badge tone={c.online ? 'good' : 'plain'}>
            {c.online ? t.couriers.online : t.couriers.offline}
          </Badge>
          {c.accountSuspended && <Badge tone="warn">{t.directory.accountSuspended}</Badge>}
        </p>
        <p className="mt-2 ws-body-sm" data-testid="courier-kind" data-kind={c.kind}>
          {t.merchantCouriers.kind[c.kind] ?? c.kind}
          {c.employerName && (
            <>
              {' · '}
              <bdi>{t.merchantCouriers.worksFor(c.employerName)}</bdi>
            </>
          )}
        </p>
        <p className="mt-2 ws-caption text-text-muted">
          {t.couriers.applied(formatDate(String(c.createdAt)))}
          {c.lastLocationAt && t.couriers.lastLocation(formatAge(t, String(c.lastLocationAt)))}
          {c.statusReason && t.couriers.reasonNote(c.statusReason)}
        </p>
        <p className="mt-2 ws-body-sm">
          <Link to="/users" search={{ id: courierId }} className="link">
            {t.directory.account}
          </Link>
        </p>
      </Card>
      <Card title={t.directory.currentDelivery}>
        {c.currentDelivery ? (
          <p className="flex flex-wrap gap-3 ws-body-sm" data-testid="current-delivery">
            {delivery(c.currentDelivery)}
          </p>
        ) : (
          <p className="ws-body-sm text-text-muted">{t.directory.noCurrentDelivery}</p>
        )}
      </Card>
      <CashPosition
        courierId={courierId}
        employer={c.kind === 'MERCHANT' ? (c.employerName ?? t.merchantCouriers.theStore) : null}
      />
      <Card title={t.directory.recentDeliveries}>
        {c.recentDeliveries.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-border" data-testid="recent-deliveries">
          {c.recentDeliveries.map((d) => (
            <li key={d.deliveryId} className="flex flex-wrap gap-3 py-2 ws-body-sm">
              {delivery(d)}
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t.directory.incidents}>
        {c.incidents.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-border" data-testid="courier-incidents">
          {c.incidents.map((i) => (
            <li key={i.incidentId} className="flex flex-wrap gap-3 py-2 ws-body-sm">
              <Link to="/orders/$orderId" params={{ orderId: i.orderId }} className="link">
                <bdi dir="ltr">{orderRef(i.orderNumber)}</bdi>
              </Link>
              <span>{t.deliveries.cause[i.cause] ?? i.cause}</span>
              {i.resolution && <span>{t.deliveries.resolution[i.resolution] ?? i.resolution}</span>}
              <span className="ms-auto ws-caption text-text-muted">
                {formatDate(String(i.createdAt))}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/**
 * The same figures as the Courier cash page (CashExposureService, D-012). A merchant courier has
 * no platform cash limit: the card says who holds their cash, and shows figures only if the
 * platform still holds some against them.
 */
function CashPosition({ courierId, employer }: { courierId: string; employer: string | null }) {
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
  });
  const c = cash.data?.ok ? cash.data.value : null;
  const exponent = limit.data?.ok ? (limit.data.value.currencyExponent ?? 0) : null;
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, exponent ?? 0)} {c?.currency}
    </bdi>
  );
  if (employer !== null && (c === null || c.heldMinor === '0')) {
    return (
      <Card title={t.directory.cashPosition}>
        {cash.data && !cash.data.ok && <Alert>{describe(cash.data.error)}</Alert>}
        <p className="ws-body-sm text-text-muted" data-testid="merchant-cash-note">
          {t.merchantCouriers.cashNote(employer)}
        </p>
      </Card>
    );
  }
  return (
    <Card title={t.directory.cashPosition}>
      {cash.data && !cash.data.ok && <Alert>{describe(cash.data.error)}</Alert>}
      {limit.data && !limit.data.ok && <Alert>{describe(limit.data.error)}</Alert>}
      {c && exponent !== null && (
        <dl className="grid sm:grid-cols-[14rem_1fr] gap-y-2 ws-body-sm" data-testid="profile-cash">
          <dt className="text-text-muted">{t.cash.inHand}</dt>
          <dd>{money(c.heldMinor)}</dd>
          <dt className="text-text-muted">{t.cash.inProgress}</dt>
          <dd>{money(c.activeExpectedMinor)}</dd>
          <dt className="text-text-muted">{t.cash.exposure}</dt>
          <dd>{money(c.exposureMinor)}</dd>
          <dt className="text-text-muted">{t.cash.limit}</dt>
          <dd>{c.limitMinor === null ? t.cash.noLimit : money(c.limitMinor)}</dd>
          <dt className="text-text-muted">{t.cash.remaining}</dt>
          <dd>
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
        </dl>
      )}
      <p className="mt-3 ws-body-sm">
        <Link to="/courier-cash" search={{ id: courierId }} className="link">
          {t.couriers.cashAndLimit}
        </Link>
      </p>
    </Card>
  );
}
