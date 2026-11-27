import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Notice, SelectField, TextField } from '../../components/ui';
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

  if (members.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (members.isError) return <Alert>{t.team.loadFailed}</Alert>;
  if (!members.data.ok) return <Alert>{describe(members.data.error)}</Alert>;
  const storeName = new Map((membership?.stores ?? []).map((s) => [s.id, s.name]));

  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm underline">
        {t.branch.back}
      </Link>
      <h1 className="text-2xl font-semibold">{t.team.title(membership?.merchantName ?? '')}</h1>
      <Card title={t.team.members}>
        {remove.data && !remove.data.ok && <Alert>{describe(remove.data.error)}</Alert>}
        <table className="w-full text-start text-sm" data-testid="members">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2 text-start">{t.team.name}</th>
              <th className="text-start">{t.common.email}</th>
              <th className="text-start">{t.team.role}</th>
              <th className="text-start">{t.team.branches}</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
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
        <div className="grid grid-cols-2 gap-4">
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
          <fieldset className="space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={allBranches}
                onChange={(e) => setAllBranches(e.target.checked)}
              />
              {t.team.allBranchesFuture}
            </label>
            {scoped &&
              stores.map((s) => (
                <label key={s.id} className="ms-6 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={storeIds.includes(s.id)}
                    onChange={(e) =>
                      setStoreIds(
                        e.target.checked
                          ? [...storeIds, s.id]
                          : storeIds.filter((id) => id !== s.id),
                      )
                    }
                  />
                  {s.name}
                </label>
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
            className="block break-all rounded-md bg-slate-100 px-3 py-2 text-sm"
            data-testid="invitation-token"
          >
            {issued.token}
          </code>
          <p className="text-xs text-slate-500">{t.team.whereToEnter}</p>
        </div>
      )}
    </Card>
  );
}
