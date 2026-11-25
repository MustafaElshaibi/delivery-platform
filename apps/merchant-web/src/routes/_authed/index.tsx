import { useMutation, useQueryClient } from '@tanstack/react-query';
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
  TextField,
} from '../../components/ui';
import { membershipsKey, OPEN_REASON, ROLE_LABEL, useMemberships } from '../../lib/branch';
import { useHydrated } from '../../lib/use-hydrated';
import { acceptInvitationSignedIn } from '../../server/portal.functions';

export const Route = createFileRoute('/_authed/')({ component: HomePage });

function HomePage() {
  const memberships = useMemberships();

  if (memberships.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (memberships.isError) return <Alert>Could not load your merchants. Try again.</Alert>;
  if (!memberships.data.ok) return <Alert>{describeFailure(memberships.data.error)}</Alert>;
  const list = memberships.data.value;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">My branches</h1>
      {list.length === 0 && (
        <p className="text-sm text-slate-500">You are not a member of any merchant.</p>
      )}
      {list.map((m) => (
        <Card key={m.merchantId}>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">{m.merchantName}</h2>
            <Badge tone="slate">{ROLE_LABEL[m.role] ?? m.role}</Badge>
            {m.merchantStatus !== 'ACTIVE' && (
              <Badge tone="amber">
                {m.merchantStatus === 'PENDING_REVIEW'
                  ? 'Awaiting platform approval'
                  : m.merchantStatus}
              </Badge>
            )}
            {m.capabilities.includes('members.manage') && (
              <Link
                to="/team/$merchantId"
                params={{ merchantId: m.merchantId }}
                className="ml-auto text-sm underline"
              >
                Team
              </Link>
            )}
          </div>
          {m.stores.length === 0 ? (
            <p className="text-sm text-slate-500">No branches yet.</p>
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
                    {s.kind === 'GROCERY' ? 'Grocery' : 'Restaurant'}
                  </span>
                  <Badge tone={s.openNow.open ? 'green' : 'slate'}>
                    {OPEN_REASON[s.openNow.reason] ?? s.openNow.reason}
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
    <Card title="Join another merchant">
      <form
        className="flex items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          accept.mutate();
        }}
      >
        <div className="flex-1">
          <TextField
            label="Invitation code"
            value={token}
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={!hydrated || accept.isPending || token.trim().length < 20}>
          Accept invitation
        </Button>
      </form>
      <div className="mt-3">
        {accept.data && !accept.data.ok && <Alert>{describeFailure(accept.data.error)}</Alert>}
        {accept.data?.ok && <Notice>Invitation accepted. The merchant is now in your list.</Notice>}
      </div>
    </Card>
  );
}
