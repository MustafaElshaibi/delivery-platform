import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  describeFailure,
  Notice,
  SelectField,
  TextField,
} from '../../components/ui';
import { ROLE_LABEL, useMemberships } from '../../lib/branch';
import { useHydrated } from '../../lib/use-hydrated';
import { inviteMember, listMembers, removeMember } from '../../server/portal.functions';

/** Owners manage the team (members.manage). The API refuses everyone else (403). */
export const Route = createFileRoute('/_authed/team/$merchantId')({ component: TeamPage });

type Role = 'OWNER' | 'MANAGER' | 'STAFF';

const ROLE_HELP: Record<Role, string> = {
  OWNER: 'Owner: everything, including the team (all branches)',
  MANAGER: 'Manager: branches, hours, menu and stock',
  STAFF: 'Staff: availability and orders',
};

function TeamPage() {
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

  if (members.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (members.isError) return <Alert>Could not load the team. Try again.</Alert>;
  if (!members.data.ok) return <Alert>{describeFailure(members.data.error)}</Alert>;
  const storeName = new Map((membership?.stores ?? []).map((s) => [s.id, s.name]));

  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm underline">
        ← My branches
      </Link>
      <h1 className="text-2xl font-semibold">Team · {membership?.merchantName}</h1>
      <Card title="Members">
        {remove.data && !remove.data.ok && <Alert>{describeFailure(remove.data.error)}</Alert>}
        <table className="w-full text-left text-sm" data-testid="members">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2">Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Branches</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {members.data.value.map((m) => (
              <tr key={m.id} data-testid={`member-${m.email ?? m.id}`}>
                <td className="py-2">{m.displayName}</td>
                <td>{m.email}</td>
                <td>
                  <Badge tone="slate">{ROLE_LABEL[m.role] ?? m.role}</Badge>
                </td>
                <td>
                  {m.allBranches
                    ? 'All branches'
                    : m.storeIds.map((id) => storeName.get(id) ?? 'Branch').join(', ')}
                </td>
                <td className="text-right">
                  {m.email !== profile.email && (
                    <Button
                      variant="ghost"
                      disabled={!hydrated || remove.isPending}
                      onClick={() => {
                        if (window.confirm(`Remove ${m.displayName} from the team?`))
                          remove.mutate(m.id);
                      }}
                    >
                      Remove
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
    <Card title="Invite a team member">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
      >
        <div className="grid grid-cols-2 gap-4">
          <TextField
            label="Member email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {(Object.keys(ROLE_HELP) as Role[]).map((r) => (
              <option key={r} value={r}>
                {ROLE_HELP[r]}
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
              All branches, including future ones
            </label>
            {scoped &&
              stores.map((s) => (
                <label key={s.id} className="ml-6 flex items-center gap-2">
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
        {invite.data && !invite.data.ok && <Alert>{describeFailure(invite.data.error)}</Alert>}
        <Button
          type="submit"
          disabled={
            !hydrated ||
            invite.isPending ||
            !email.includes('@') ||
            (scoped && storeIds.length === 0)
          }
        >
          Create invitation
        </Button>
      </form>
      {issued && (
        <div className="mt-4 space-y-2">
          <Notice>
            Invitation for {issued.email} created. Give them this code; it is shown only once and
            expires {new Date(String(issued.expiresAt)).toLocaleString()}.
          </Notice>
          <code
            className="block break-all rounded-md bg-slate-100 px-3 py-2 text-sm"
            data-testid="invitation-token"
          >
            {issued.token}
          </code>
          <p className="text-xs text-slate-500">
            They enter it on the “Create your account” page of this portal, or on their home page if
            they already work with another merchant.
          </p>
        </div>
      )}
    </Card>
  );
}
