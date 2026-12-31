import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { ApplicationsPanel, useApplications } from '../../components/applications-panel';
import { BranchToday } from '../../components/branch-today';
import { Icon } from '../../components/icon';
import { usePlace } from '../../components/side-nav';
import { StoreAccount } from '../../components/store-account';
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  Card,
  Empty,
  Loading,
  Notice,
  PageHead,
  TextField,
} from '../../components/ui';
import { useWaitingByBranch } from '../../components/waiting-orders-alert';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { type MembershipView, membershipsKey, useMemberships } from '../../lib/branch';
import { merchantSections } from '../../lib/branch-sections';
import { storeTile } from '../../lib/store-tile';
import { useHydrated } from '../../lib/use-hydrated';
import { acceptInvitationSignedIn } from '../../server/portal.functions';

export const Route = createFileRoute('/_authed/')({ component: HomePage });

function HomePage() {
  const t = useT();
  const describe = useDescribeError();
  const memberships = useMemberships();
  const applications = useApplications();
  const place = usePlace();
  const waitingOrders = useWaitingByBranch();

  if (memberships.isPending) return <Loading>{t.common.loading}</Loading>;
  if (memberships.isError) return <Alert>{t.home.loadFailed}</Alert>;
  if (!memberships.data.ok) return <Alert>{describe(memberships.data.error)}</Alert>;
  const list = memberships.data.value;
  const waiting = applications.data?.ok ? applications.data.value : [];

  return (
    <div className="space-y-6">
      <PageHead title={t.shell.myBranches} />
      {list.length === 0 && waiting.length === 0 && <Empty icon="store">{t.home.noMerchant}</Empty>}
      <ApplicationsPanel applications={waiting} />
      {list.map((m) => (
        <Merchant
          key={m.merchantId}
          membership={m}
          inSidebar={place?.membership.merchantId === m.merchantId}
          waiting={waitingOrders}
        />
      ))}
      <JoinAnotherMerchant />
    </div>
  );
}

const pill = buttonClass({ variant: 'ghost', size: 'sm' });

function Merchant({
  membership: m,
  inSidebar,
  waiting,
}: {
  membership: MembershipView;
  inSidebar: boolean;
  waiting: ReadonlyMap<string, number>;
}) {
  const t = useT();
  const locale = useLocale();
  const params = { merchantId: m.merchantId };
  const handlesOrders = m.capabilities.includes('orders.handle');
  return (
    <Card>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <h2 className="ws-title">{m.merchantName}</h2>
        <Badge tone="slate">{t.roles[m.role] ?? m.role}</Badge>
        {m.merchantStatus !== 'ACTIVE' && (
          <Badge tone="amber">
            {m.merchantStatus === 'PENDING_REVIEW' ? t.home.awaitingApproval : m.merchantStatus}
          </Badge>
        )}
        {/* On a wide screen the sidebar has these for the merchant it is about. */}
        <div className={`flex flex-wrap gap-2 lg:ms-auto ${inSidebar ? 'lg:hidden' : ''}`}>
          {merchantSections(t, m).map(({ to, label, icon }) => (
            <Link key={to} to={to} params={params as never} className={pill}>
              <Icon name={icon} small />
              {label}
            </Link>
          ))}
        </div>
      </div>
      <div className="mb-3 empty:hidden">
        <StoreAccount merchantId={m.merchantId} />
      </div>
      {m.stores.length === 0 ? (
        <Empty icon="store">{t.home.noBranches}</Empty>
      ) : (
        <ul
          className={`grid gap-3 ${m.stores.length > 1 ? 'xl:grid-cols-2' : ''}`}
          data-testid={`branches-${m.merchantName}`}
        >
          {m.stores.map((s) => (
            <li
              key={s.id}
              className="relative flex flex-col gap-4 rounded-card bg-surface-sunken p-4"
            >
              <div className="flex items-center gap-4">
                <span
                  aria-hidden
                  className={`ws-tile size-14 flex-none text-deep dark:text-on-accent ${
                    storeTile(s.type.icon).tile
                  }`}
                >
                  <Icon name={storeTile(s.type.icon).icon} className="size-7" />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  {/* The whole card opens the branch; the orders button stands above it. */}
                  <Link
                    to="/stores/$storeId"
                    params={{ storeId: s.id }}
                    id={`branch-${s.id}`}
                    className="ws-title-sm block truncate after:absolute after:inset-0 after:rounded-card hover:underline"
                  >
                    {s.name}
                  </Link>
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={s.openNow.open ? 'green' : 'amber'}>
                      {t.openReason[s.openNow.reason] ?? s.openNow.reason}
                    </Badge>
                    <span className="ws-caption ws-muted">
                      {locale === 'ar' ? s.type.nameAr : s.type.name}
                    </span>
                  </p>
                </div>
                {handlesOrders && (
                  <Link
                    to="/stores/$storeId/orders"
                    params={{ storeId: s.id }}
                    aria-describedby={`branch-${s.id}`}
                    className={`${buttonClass({ size: 'sm' })} relative z-10`}
                  >
                    {t.branch.orders}
                  </Link>
                )}
              </div>
              {/* Above the card's link, so that the chart answers to the pointer. */}
              <div className="relative z-10 empty:hidden">
                <BranchToday
                  storeId={s.id}
                  waiting={handlesOrders ? (waiting.get(s.id) ?? 0) : undefined}
                  maySeeSales={m.capabilities.includes('sales.view')}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Existing members accept an invitation from another merchant without a new account. */
function JoinAnotherMerchant() {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const acceptFn = useServerFn(acceptInvitationSignedIn);
  const hydrated = useHydrated();
  const [token, setToken] = useState('');
  const accept = useMutation({
    mutationFn: () => acceptFn({ data: { token: token.trim() } }),
    onSuccess: async (r) => {
      if (r.ok) {
        setToken('');
        await queryClient.invalidateQueries({ queryKey: membershipsKey });
      }
    },
  });
  return (
    <Card title={t.home.joinTitle}>
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          accept.mutate();
        }}
      >
        <div className="flex-1">
          <TextField
            label={t.home.invitationCode}
            value={token}
            dir="ltr"
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <Button
          variant="ghost"
          type="submit"
          disabled={!hydrated || accept.isPending || token.trim().length < 20}
        >
          {t.home.accept}
        </Button>
      </form>
      <div className="mt-3">
        {accept.data && !accept.data.ok && <Alert>{describe(accept.data.error)}</Alert>}
        {accept.data && !accept.data.ok && accept.data.error.code === 'EMAIL_NOT_VERIFIED' && (
          <Link to="/accept-invitation" className="mt-2 inline-block ws-body-sm underline">
            {t.home.openInvitationPage}
          </Link>
        )}
        {accept.data?.ok && <Notice>{t.home.accepted}</Notice>}
      </div>
    </Card>
  );
}
