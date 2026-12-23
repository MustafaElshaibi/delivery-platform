import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { ApplicationsPanel, useApplications } from '../../components/applications-panel';
import { Alert, Badge, Button, Card, Notice, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { membershipsKey, useMemberships } from '../../lib/branch';
import { useHydrated } from '../../lib/use-hydrated';
import { acceptInvitationSignedIn } from '../../server/portal.functions';

export const Route = createFileRoute('/_authed/')({ component: HomePage });

function HomePage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const memberships = useMemberships();
  const applications = useApplications();

  if (memberships.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (memberships.isError) return <Alert>{t.home.loadFailed}</Alert>;
  if (!memberships.data.ok) return <Alert>{describe(memberships.data.error)}</Alert>;
  const list = memberships.data.value;
  const waiting = applications.data?.ok ? applications.data.value : [];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.shell.myBranches}</h1>
      {list.length === 0 && waiting.length === 0 && (
        <p className="text-sm text-slate-500">{t.home.noMerchant}</p>
      )}
      <ApplicationsPanel applications={waiting} />
      {list.map((m) => (
        <Card key={m.merchantId}>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">{m.merchantName}</h2>
            <Badge tone="slate">{t.roles[m.role] ?? m.role}</Badge>
            {m.merchantStatus !== 'ACTIVE' && (
              <Badge tone="amber">
                {m.merchantStatus === 'PENDING_REVIEW' ? t.home.awaitingApproval : m.merchantStatus}
              </Badge>
            )}
            {m.role === 'OWNER' && (
              <Link
                to="/documents/$merchantId"
                params={{ merchantId: m.merchantId }}
                className="ms-auto text-sm underline"
              >
                {t.home.documents}
              </Link>
            )}
            {m.capabilities.includes('couriers.manage') && (
              <Link
                to="/couriers/$merchantId"
                params={{ merchantId: m.merchantId }}
                className="text-sm underline"
              >
                {t.couriers.link}
              </Link>
            )}
            {m.capabilities.includes('settlements.view') && (
              <Link
                to="/settlements/$merchantId"
                params={{ merchantId: m.merchantId }}
                className="text-sm underline"
              >
                {t.settlements.link}
              </Link>
            )}
            {m.capabilities.includes('members.manage') && (
              <Link
                to="/team/$merchantId"
                params={{ merchantId: m.merchantId }}
                className="text-sm underline"
              >
                {t.home.team}
              </Link>
            )}
          </div>
          {m.stores.length === 0 ? (
            <p className="text-sm text-slate-500">{t.home.noBranches}</p>
          ) : (
            <ul className="divide-y divide-slate-100" data-testid={`branches-${m.merchantName}`}>
              {m.stores.map((s) => (
                <li key={s.id} className="flex items-center gap-3 py-3 text-sm">
                  <Link
                    to="/stores/$storeId"
                    params={{ storeId: s.id }}
                    className="font-medium underline"
                  >
                    {s.name}
                  </Link>
                  <span className="text-slate-500">
                    {locale === 'ar' ? s.type.nameAr : s.type.name}
                  </span>
                  <Badge tone={s.openNow.open ? 'green' : 'slate'}>
                    {t.openReason[s.openNow.reason] ?? s.openNow.reason}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
      <JoinAnotherMerchant />
    </div>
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
        className="flex items-end gap-3"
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
        <Button type="submit" disabled={!hydrated || accept.isPending || token.trim().length < 20}>
          {t.home.accept}
        </Button>
      </form>
      <div className="mt-3">
        {accept.data && !accept.data.ok && <Alert>{describe(accept.data.error)}</Alert>}
        {accept.data && !accept.data.ok && accept.data.error.code === 'EMAIL_NOT_VERIFIED' && (
          <Link to="/accept-invitation" className="mt-2 inline-block text-sm underline">
            {t.home.openInvitationPage}
          </Link>
        )}
        {accept.data?.ok && <Notice>{t.home.accepted}</Notice>}
      </div>
    </Card>
  );
}
