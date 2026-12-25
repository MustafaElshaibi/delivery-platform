import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useFormatDate } from '../../components/directory';
import { Alert, Badge, Card, Loading, StatusTag } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { orderRef } from '../../lib/delivery-labels';
import { customerProfile } from '../../server/directory.functions';
import { getCashBlock, getUser } from '../../server/users.functions';

export const Route = createFileRoute('/_authed/customers/$customerId')({
  beforeLoad: ({ context }) => {
    if (
      !hasPermission(context.profile, 'users.read') ||
      !hasPermission(context.profile, 'orders.read')
    ) {
      throw redirect({ to: '/' });
    }
  },
  component: CustomerProfilePage,
});

function CustomerProfilePage() {
  const t = useT();
  const describe = useDescribeError();
  const formatDate = useFormatDate();
  const { customerId } = Route.useParams();
  const profileFn = useServerFn(customerProfile);
  const userFn = useServerFn(getUser);
  const blockFn = useServerFn(getCashBlock);
  const profile = useQuery({
    queryKey: ['customer-profile', customerId],
    queryFn: () => profileFn({ data: { customerId } }),
    staleTime: 0,
  });
  // Contacts and the no-show review come from the existing account endpoints.
  const user = useQuery({
    queryKey: ['admin-user', customerId],
    queryFn: () => userFn({ data: { userId: customerId } }),
  });
  const block = useQuery({
    queryKey: ['admin-cash-block', customerId],
    queryFn: () => blockFn({ data: { userId: customerId } }),
    staleTime: 0,
  });

  if (!profile.data) return <Loading>{t.common.loading}</Loading>;
  if (!profile.data.ok) return <Alert>{describe(profile.data.error)}</Alert>;
  const c = profile.data.value;
  const account = user.data?.ok ? user.data.user : null;
  const review = block.data?.ok ? block.data.block : null;

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{c.displayName || t.couriers.unnamed}</h1>
      <Card>
        <p className="flex flex-wrap items-center gap-3 ws-body-sm">
          <bdi dir="ltr" className="font-mono">
            {account?.phone ?? '—'}
          </bdi>
          <bdi dir="ltr">{account?.email ?? ''}</bdi>
          <Badge>{c.phoneVerified ? t.users.verified : t.users.unverified}</Badge>
          {c.suspended && <Badge tone="warn">{t.directory.accountSuspended}</Badge>}
          <span className="ws-caption text-text-muted">{formatDate(String(c.createdAt))}</span>
        </p>
        <p className="mt-2 ws-body-sm">
          <Link to="/users" search={{ id: customerId }} className="link">
            {t.directory.account}
          </Link>
        </p>
      </Card>
      <Card title={t.users.cashOrders}>
        {block.data && !block.data.ok && <Alert>{describe(block.data.error)}</Alert>}
        {review && (
          <p className="ws-body-sm" data-testid="profile-cash-block" data-blocked={review.blocked}>
            {review.blocked ? t.users.cashBlocked : t.users.cashAllowed}{' '}
            {t.users.noShows(review.noShows, review.threshold, review.windowDays)}
          </p>
        )}
        <h3 className="mt-4 mb-2 ws-body-sm font-semibold">{t.directory.liftHistory}</h3>
        {c.cashBlockLifts.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-border" data-testid="lift-history">
          {c.cashBlockLifts.map((l) => (
            <li key={String(l.createdAt)} className="flex flex-wrap gap-3 py-2 ws-body-sm">
              <span>{l.reason}</span>
              <span className="text-text-muted">{l.liftedByName}</span>
              <span className="ms-auto ws-caption text-text-muted">
                {formatDate(String(l.createdAt))}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t.directory.recentOrders}>
        {c.recentOrders.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-border" data-testid="recent-orders">
          {c.recentOrders.map((o) => (
            <li key={o.orderId} className="flex flex-wrap gap-3 py-2 ws-body-sm">
              <Link to="/orders/$orderId" params={{ orderId: o.orderId }} className="link">
                <bdi dir="ltr">{orderRef(o.orderNumber)}</bdi>
              </Link>
              <span>{o.storeName}</span>
              <span data-status={o.status}>
                <StatusTag status={o.status}>{t.orders.status[o.status] ?? o.status}</StatusTag>
              </span>
              <bdi dir="ltr">
                {formatMinor(o.payableMinor, o.currencyExponent)} {o.currency}
              </bdi>
              <span className="ms-auto ws-caption text-text-muted">
                {formatDate(String(o.createdAt))}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t.directory.addresses}>
        {c.addresses.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-border" data-testid="addresses">
          {c.addresses.map((a) => (
            <li key={a.addressId} className="flex flex-wrap gap-3 py-2 ws-body-sm">
              <span className="font-medium">{a.label}</span>
              <span>{a.line}</span>
              {a.isDefault && <Badge>{t.directory.defaultAddress}</Badge>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
