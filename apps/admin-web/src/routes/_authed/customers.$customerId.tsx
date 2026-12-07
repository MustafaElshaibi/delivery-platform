import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Badge, useFormatDate } from '../../components/directory';
import { Alert, Card } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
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

  if (!profile.data) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (!profile.data.ok) return <Alert>{describe(profile.data.error)}</Alert>;
  const c = profile.data.value;
  const account = user.data?.ok ? user.data.user : null;
  const review = block.data?.ok ? block.data.block : null;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{c.displayName || t.couriers.unnamed}</h1>
      <Card>
        <p className="flex flex-wrap items-center gap-3 text-sm">
          <bdi dir="ltr" className="font-mono">
            {account?.phone ?? '—'}
          </bdi>
          <bdi dir="ltr">{account?.email ?? ''}</bdi>
          <Badge>{c.phoneVerified ? t.users.verified : t.users.unverified}</Badge>
          {c.suspended && <Badge tone="warn">{t.directory.accountSuspended}</Badge>}
          <span className="text-xs text-slate-500">{formatDate(String(c.createdAt))}</span>
        </p>
        <p className="mt-2 text-sm">
          <Link to="/users" search={{ id: customerId }} className="underline">
            {t.directory.account}
          </Link>
        </p>
      </Card>
      <Card title={t.users.cashOrders}>
        {block.data && !block.data.ok && <Alert>{describe(block.data.error)}</Alert>}
        {review && (
          <p className="text-sm" data-testid="profile-cash-block" data-blocked={review.blocked}>
            {review.blocked ? t.users.cashBlocked : t.users.cashAllowed}{' '}
            {t.users.noShows(review.noShows, review.threshold, review.windowDays)}
          </p>
        )}
        <h3 className="mt-4 mb-2 text-sm font-semibold">{t.directory.liftHistory}</h3>
        {c.cashBlockLifts.length === 0 && (
          <p className="text-sm text-slate-500">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-slate-100" data-testid="lift-history">
          {c.cashBlockLifts.map((l) => (
            <li key={String(l.createdAt)} className="flex flex-wrap gap-3 py-2 text-sm">
              <span>{l.reason}</span>
              <span className="text-slate-600">{l.liftedByName}</span>
              <span className="ms-auto text-xs text-slate-500">
                {formatDate(String(l.createdAt))}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t.directory.recentOrders}>
        {c.recentOrders.length === 0 && (
          <p className="text-sm text-slate-500">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-slate-100" data-testid="recent-orders">
          {c.recentOrders.map((o) => (
            <li key={o.orderId} className="flex flex-wrap gap-3 py-2 text-sm">
              <Link to="/orders/$orderId" params={{ orderId: o.orderId }} className="underline">
                <bdi dir="ltr">#{o.orderId.slice(-6).toUpperCase()}</bdi>
              </Link>
              <span>{o.storeName}</span>
              <span data-status={o.status}>{t.orders.status[o.status] ?? o.status}</span>
              <bdi dir="ltr">
                {formatMinor(o.payableMinor, o.currencyExponent)} {o.currency}
              </bdi>
              <span className="ms-auto text-xs text-slate-500">
                {formatDate(String(o.createdAt))}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t.directory.addresses}>
        {c.addresses.length === 0 && (
          <p className="text-sm text-slate-500">{t.directory.nothing}</p>
        )}
        <ul className="divide-y divide-slate-100" data-testid="addresses">
          {c.addresses.map((a) => (
            <li key={a.addressId} className="flex flex-wrap gap-3 py-2 text-sm">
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
