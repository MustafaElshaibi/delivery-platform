import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { AccountSearch } from '../../components/account-search';
import {
  Alert,
  Button,
  Card,
  errorMessages,
  Loading,
  Notice,
  StatusTag,
  TextField,
} from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import {
  activateUser,
  endUserSessions,
  getCashBlock,
  getUser,
  grantRole,
  liftCashBlock,
  resetUserMfa,
  revokeRole,
  suspendUser,
} from '../../server/users.functions';

export const Route = createFileRoute('/_authed/users')({
  validateSearch: z.object({ id: z.uuid().optional() }),
  component: UsersPage,
});

function UsersPage() {
  const t = useT();
  const { id } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const hydrated = useHydrated();
  const form = useForm({
    defaultValues: { userId: id ?? '' },
    validators: { onSubmit: z.object({ userId: z.uuid(t.users.validId) }) },
    onSubmit: ({ value }) => navigate({ search: { id: value.userId } }),
  });

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.users.title}</h1>
      <Card title={t.users.find}>
        <AccountSearch />
        <form
          className="mt-5 border-t border-border pt-5 flex flex-wrap items-end gap-3"
          noValidate
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <div className="flex-1">
            <form.Field name="userId">
              {(field) => (
                <TextField
                  label={t.users.userId}
                  dir="ltr"
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value.trim())}
                  errors={errorMessages(field.state.meta.errors)}
                />
              )}
            </form.Field>
          </div>
          <Button type="submit" variant="ghost" disabled={!hydrated}>
            {t.users.lookUp}
          </Button>
        </form>
        <p className="mt-2 ws-caption text-text-muted">
          {t.users.others}{' '}
          {hasPermission(profile, 'deliveries.manage') &&
            hasPermission(profile, 'courier_cash.read') && (
              <Link to="/courier-directory" className="link">
                {t.nav.courierDirectory}
              </Link>
            )}
        </p>
      </Card>
      {id && <UserDetails key={id} userId={id} />}
    </div>
  );
}

function UserDetails({ userId }: { userId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const getUserFn = useServerFn(getUser);
  const suspendFn = useServerFn(suspendUser);
  const activateFn = useServerFn(activateUser);
  const [reason, setReason] = useState('');
  const queryKey = ['admin-user', userId];
  const user = useQuery({ queryKey, queryFn: () => getUserFn({ data: { userId } }) });

  const action = useMutation({
    mutationFn: async (kind: 'suspend' | 'activate') =>
      kind === 'suspend'
        ? suspendFn({ data: { userId, reason } })
        : activateFn({ data: { userId } }),
    onSuccess: (result) => {
      if (result.ok) {
        setReason('');
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });

  if (user.isPending) return <Loading>{t.common.loading}</Loading>;
  if (user.isError) return <Alert>{t.users.loadFailed}</Alert>;
  if (!user.data.ok) return <Alert>{describe(user.data.error)}</Alert>;

  const u = user.data.user;
  return (
    <Card title={u.displayName}>
      <dl className="mb-6 grid sm:grid-cols-[10rem_1fr] gap-y-2 ws-body-sm">
        <dt className="text-text-muted">{t.common.status}</dt>
        <dd data-testid="user-status" data-status={u.status}>
          <StatusTag status={u.status}>{t.userStatus[u.status] ?? u.status}</StatusTag>
        </dd>
        <dt className="text-text-muted">{t.users.phone}</dt>
        <dd>
          <bdi>{u.phone ?? '—'}</bdi>{' '}
          {u.phone && (u.phoneVerified ? t.users.verified : t.users.unverified)}
        </dd>
        <dt className="text-text-muted">{t.common.email}</dt>
        <dd>
          <bdi>{u.email ?? '—'}</bdi>{' '}
          {u.email && (u.emailVerified ? t.users.verified : t.users.unverified)}
        </dd>
        <dt className="text-text-muted">{t.users.locked}</dt>
        <dd>{u.locked ? t.users.lockedYes : t.common.no}</dd>
      </dl>
      {action.data && !action.data.ok && <Alert>{describe(action.data.error)}</Alert>}
      {u.status === 'ACTIVE' ? (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="flex-1">
            <TextField
              label={t.users.auditReason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <Button
            variant="danger"
            disabled={reason.trim().length < 3 || action.isPending}
            onClick={() => action.mutate('suspend')}
          >
            {t.users.suspend}
          </Button>
        </div>
      ) : (
        <Button
          className="mt-4"
          disabled={action.isPending}
          onClick={() => action.mutate('activate')}
        >
          {t.users.reactivate}
        </Button>
      )}
      <EndSessionsSection userId={userId} />
      <MfaResetSection userId={userId} enabled={u.mfaEnabled} />
      {u.roles.includes('CUSTOMER') && <CashBlockSection userId={userId} />}
      <RolesSection userId={userId} roles={u.roles} />
    </Card>
  );
}

/** Signs the account out everywhere, without suspending it. The API decides who may. */
function EndSessionsSection({ userId }: { userId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const endFn = useServerFn(endUserSessions);
  const { profile } = Route.useRouteContext();
  const [reason, setReason] = useState('');
  const end = useMutation({
    mutationFn: () => endFn({ data: { userId, reason } }),
    onSuccess: (result) => {
      if (result.ok) setReason('');
    },
  });
  if (!hasPermission(profile, 'users.suspend') || profile.id === userId) return null;
  return (
    <section className="mt-8 border-t border-border pt-6" data-testid="end-sessions">
      <h3 className="mb-3 font-semibold">{t.users.sessions}</h3>
      <p className="mb-3 ws-body-sm text-text-muted">{t.users.endSessionsIntro}</p>
      {end.data && !end.data.ok && <Alert>{describe(end.data.error)}</Alert>}
      {end.data?.ok && <Notice className="mb-3">{t.users.sessionsEnded}</Notice>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1">
          <TextField
            label={t.users.sessionsReason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Button
          variant="danger"
          disabled={reason.trim().length < 3 || end.isPending}
          onClick={() => end.mutate()}
        >
          {t.users.endSessions}
        </Button>
      </div>
    </section>
  );
}

const IDENTITY_CHECKS = ['IN_PERSON', 'KNOWN_MANAGER', 'ONBOARDING_DOCUMENTS'] as const;
type IdentityCheck = (typeof IDENTITY_CHECKS)[number];

/** Removes a lost second factor after the person's identity was checked (D-061c). */
function MfaResetSection({ userId, enabled }: { userId: string; enabled: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const resetFn = useServerFn(resetUserMfa);
  const { profile } = Route.useRouteContext();
  const [reason, setReason] = useState('');
  const [check, setCheck] = useState<IdentityCheck | ''>('');
  const reset = useMutation({
    mutationFn: (identityCheck: IdentityCheck) =>
      resetFn({ data: { userId, reason, identityCheck } }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setReason('');
      setCheck('');
      await queryClient.invalidateQueries({ queryKey: ['admin-user', userId] });
    },
  });
  if (!hasPermission(profile, 'users.mfa_reset') || profile.id === userId) return null;
  if (!enabled && !reset.data?.ok) return null;
  return (
    <section className="mt-8 border-t border-border pt-6" data-testid="mfa-reset">
      <h3 className="mb-3 font-semibold">{t.users.mfaReset}</h3>
      {reset.data?.ok ? (
        <Notice>{t.users.mfaResetDone}</Notice>
      ) : (
        <>
          <p className="mb-3 ws-body-sm text-text-muted">{t.users.mfaResetIntro}</p>
          {reset.data && !reset.data.ok && <Alert>{describe(reset.data.error)}</Alert>}
          <label className="ws-field mb-3">
            <span className="ws-field__label">{t.users.identityCheck}</span>
            <select
              value={check}
              onChange={(e) => setCheck(IDENTITY_CHECKS.find((c) => c === e.target.value) ?? '')}
              className="ws-input"
            >
              <option value="">{t.users.chooseIdentityCheck}</option>
              {IDENTITY_CHECKS.map((c) => (
                <option key={c} value={c}>
                  {t.users.identityChecks[c]}
                </option>
              ))}
            </select>
          </label>
          <TextField
            label={t.users.mfaResetReason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="mt-1 mb-3 ws-caption text-text-muted">{t.users.mfaResetHint}</p>
          <Button
            variant="danger"
            disabled={!check || reason.trim().length < 3 || reset.isPending}
            onClick={() => check && reset.mutate(check)}
          >
            {t.users.mfaResetAction}
          </Button>
        </>
      )}
    </section>
  );
}

/** The no-show review (D-021): why cash orders are blocked, and lifting it with a reason. */
function CashBlockSection({ userId }: { userId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const getFn = useServerFn(getCashBlock);
  const liftFn = useServerFn(liftCashBlock);
  const [reason, setReason] = useState('');
  const { profile } = Route.useRouteContext();
  const queryKey = ['admin-cash-block', userId];
  const block = useQuery({ queryKey, queryFn: () => getFn({ data: { userId } }) });
  const lift = useMutation({
    mutationFn: () => liftFn({ data: { userId, reason } }),
    onSuccess: async (result) => {
      if (result.ok) setReason('');
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  if (!block.data) return null;
  if (!block.data.ok) return <Alert>{describe(block.data.error)}</Alert>;
  const b = block.data.block;
  return (
    <section className="mt-8 border-t border-border pt-6" data-testid="cash-block">
      <h3 className="mb-3 font-semibold">{t.users.cashOrders}</h3>
      <p className="ws-body-sm" data-testid="cash-block-status" data-blocked={b.blocked}>
        {b.blocked ? t.users.cashBlocked : t.users.cashAllowed}{' '}
        {t.users.noShows(b.noShows, b.threshold, b.windowDays)}
      </p>
      {lift.data && !lift.data.ok && <Alert>{describe(lift.data.error)}</Alert>}
      {b.blocked && hasPermission(profile, 'customers.cash_block.lift') && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="flex-1">
            <TextField
              label={t.users.reviewReason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <Button
            disabled={reason.trim().length < 3 || lift.isPending}
            onClick={() => lift.mutate()}
          >
            {t.users.liftBlock}
          </Button>
        </div>
      )}
    </section>
  );
}

const ROLE_VALUES = [
  'SUPPORT',
  'FINANCE',
  'OPS_ADMIN',
  'SUPER_ADMIN',
  'COURIER',
  'CUSTOMER',
] as const;
type RoleValue = (typeof ROLE_VALUES)[number];

/**
 * Grant/revoke roles. Shown to everyone with access to this page; the API decides: platform
 * roles need roles.platform.manage, account roles roles.account.manage, nobody can change their
 * own roles, and the last super administrator cannot be removed (ADR-0006).
 */
function RolesSection({ userId, roles }: { userId: string; roles: string[] }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const grantFn = useServerFn(grantRole);
  const revokeFn = useServerFn(revokeRole);
  const available = ROLE_VALUES.filter((r) => !roles.includes(r));
  const [selected, setSelected] = useState<RoleValue | ''>('');
  const change = useMutation({
    mutationFn: (input: { kind: 'grant' | 'revoke'; role: RoleValue }) =>
      input.kind === 'grant'
        ? grantFn({ data: { userId, role: input.role } })
        : revokeFn({ data: { userId, role: input.role } }),
    onSuccess: (result) => {
      if (result.ok) {
        setSelected('');
        void queryClient.invalidateQueries({ queryKey: ['admin-user', userId] });
      }
    },
  });
  const label = (role: string) => t.roles[role] ?? role;

  return (
    <section className="mt-8 border-t border-border pt-6">
      <h3 className="mb-3 font-semibold">{t.users.roles}</h3>
      {change.data && !change.data.ok && <Alert>{describe(change.data.error)}</Alert>}
      <ul className="my-3 space-y-2" data-testid="user-roles">
        {roles.length === 0 && <li className="ws-body-sm text-text-muted">{t.users.noRoles}</li>}
        {roles.map((role) => (
          <li key={role} className="flex items-center justify-between ws-body-sm">
            <span>{label(role)}</span>
            <Button
              variant="ghost"
              disabled={change.isPending}
              aria-label={t.users.removeRole(label(role))}
              onClick={() => {
                const role_ = ROLE_VALUES.find((r) => r === role);
                if (role_) change.mutate({ kind: 'revoke', role: role_ });
              }}
            >
              {t.common.remove}
            </Button>
          </li>
        ))}
      </ul>
      {available.length > 0 && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="block flex-1 ws-body-sm">
            <span className="ws-field__label">{t.users.grantRole}</span>
            <select
              value={selected}
              onChange={(e) => setSelected(ROLE_VALUES.find((r) => r === e.target.value) ?? '')}
              className="ws-input"
            >
              <option value="">{t.users.chooseRole}</option>
              {available.map((role) => (
                <option key={role} value={role}>
                  {label(role)}
                </option>
              ))}
            </select>
          </label>
          <Button
            disabled={!selected || change.isPending}
            onClick={() => selected && change.mutate({ kind: 'grant', role: selected })}
          >
            {t.users.grant}
          </Button>
        </div>
      )}
    </section>
  );
}
