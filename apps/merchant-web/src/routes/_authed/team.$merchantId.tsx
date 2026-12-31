import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CheckField,
  Loading,
  Notice,
  PageHead,
  SelectField,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { useMemberships } from '../../lib/branch';
import { useHydrated } from '../../lib/use-hydrated';
import { inviteMember, listMembers, removeMember } from '../../server/portal.functions';

/** Owners manage the team (members.manage). The API refuses everyone else (403). */
export const Route = createFileRoute('/_authed/team/$merchantId')({ component: TeamPage });

type Role = 'OWNER' | 'MANAGER' | 'STAFF';
const ROLES: Role[] = ['OWNER', 'MANAGER', 'STAFF'];

function TeamPage() {
  const t = useT();
  const describe = useDescribeError();
  const { merchantId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const memberships = useMemberships();
  const membersFn = useServerFn(listMembers);
  const removeFn = useServerFn(removeMember);
  const hydrated = useHydrated();
  const key = ['members', merchantId];
  const members = useQuery({ queryKey: key, queryFn: () => membersFn({ data: { merchantId } }) });
  const remove = useMutation({
    mutationFn: (memberId: string) => removeFn({ data: { merchantId, memberId } }),
    onSuccess: async (r) => {
      if (r.ok) await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const membership = memberships.data?.ok
    ? memberships.data.value.find((m) => m.merchantId === merchantId)
    : undefined;

  if (members.isPending) return <Loading shape="table">{t.common.loading}</Loading>;
  if (members.isError) return <Alert>{t.team.loadFailed}</Alert>;
  if (!members.data.ok) return <Alert>{describe(members.data.error)}</Alert>;
  const storeName = new Map((membership?.stores ?? []).map((s) => [s.id, s.name]));

  return (
    <div className="space-y-6">
      <PageHead
        back={{ to: '/', label: t.branch.back }}
        title={t.team.title(membership?.merchantName ?? '')}
      />
      <Card title={t.team.members}>
        {remove.data && !remove.data.ok && <Alert>{describe(remove.data.error)}</Alert>}
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="ws-table" data-testid="members">
            <thead className="text-text-muted">
              <tr>
                <th className="py-2 text-start">{t.team.name}</th>
                <th className="text-start">{t.common.email}</th>
                <th className="text-start">{t.team.role}</th>
                <th className="text-start">{t.team.branches}</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {members.data.value.map((m) => (
                <tr key={m.id} data-testid={`member-${m.email ?? m.id}`}>
                  <td className="py-2">{m.displayName}</td>
                  <td>
                    <bdi>{m.email}</bdi>
                  </td>
                  <td>
                    <Badge tone="slate">{t.roles[m.role] ?? m.role}</Badge>
                  </td>
                  <td>
                    {m.allBranches
                      ? t.team.allBranches
                      : m.storeIds.map((id) => storeName.get(id) ?? t.team.branch).join('، ')}
                  </td>
                  <td className="text-end">
                    {m.email !== profile.email && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!hydrated || remove.isPending}
                        onClick={() => {
                          if (window.confirm(t.team.confirmRemove(m.displayName)))
                            remove.mutate(m.id);
                        }}
                      >
                        {t.common.remove}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <InviteCard
        merchantId={merchantId}
        stores={membership?.stores ?? []}
        onInvited={() => queryClient.invalidateQueries({ queryKey: key })}
      />
    </div>
  );
}

function InviteCard({
  merchantId,
  stores,
  onInvited,
}: {
  merchantId: string;
  stores: { id: string; name: string }[];
  onInvited: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const inviteFn = useServerFn(inviteMember);
  const hydrated = useHydrated();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('STAFF');
  const [allBranches, setAllBranches] = useState(true);
  const [storeIds, setStoreIds] = useState<string[]>([]);
  const scoped = role !== 'OWNER' && !allBranches;
  const invite = useMutation({
    mutationFn: () =>
      inviteFn({
        data: { merchantId, email, role, allBranches: !scoped, storeIds: scoped ? storeIds : [] },
      }),
    onSuccess: (r) => {
      if (r.ok) {
        setEmail('');
        onInvited();
      }
    },
  });
  const issued = invite.data?.ok ? invite.data.value : null;

  return (
    <Card title={t.team.inviteTitle}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t.team.memberEmail}
            type="email"
            dir="ltr"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <SelectField
            label={t.team.role}
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {t.team.roleHelp[r]}
              </option>
            ))}
          </SelectField>
        </div>
        {role !== 'OWNER' && (
          <fieldset className="space-y-2 ws-body-sm">
            <CheckField
              label={t.team.allBranchesFuture}
              checked={allBranches}
              onChange={(e) => setAllBranches(e.target.checked)}
            />
            {scoped &&
              stores.map((s) => (
                <CheckField
                  key={s.id}
                  className="ms-8"
                  label={s.name}
                  checked={storeIds.includes(s.id)}
                  onChange={(e) =>
                    setStoreIds(
                      e.target.checked ? [...storeIds, s.id] : storeIds.filter((id) => id !== s.id),
                    )
                  }
                />
              ))}
          </fieldset>
        )}
        {invite.data && !invite.data.ok && <Alert>{describe(invite.data.error)}</Alert>}
        <Button
          type="submit"
          disabled={
            !hydrated ||
            invite.isPending ||
            !email.includes('@') ||
            (scoped && storeIds.length === 0)
          }
        >
          {t.team.createInvitation}
        </Button>
      </form>
      {issued && (
        <div className="mt-4 space-y-2">
          <Notice>
            {t.team.issued(
              issued.email,
              new Intl.DateTimeFormat(intlLocale(locale), {
                dateStyle: 'medium',
                timeStyle: 'short',
              }).format(new Date(String(issued.expiresAt))),
            )}
          </Notice>
          <code
            dir="ltr"
            className="block rounded-control bg-surface-sunken px-4 py-3 break-all select-all"
            data-testid="invitation-token"
          >
            {issued.token}
          </code>
          <p className="ws-caption text-text-muted">{t.team.whereToEnter}</p>
        </div>
      )}
    </Card>
  );
}
