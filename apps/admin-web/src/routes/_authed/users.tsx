import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { useHydrated } from '../../lib/use-hydrated';
import { Alert, Button, Card, describeError, errorMessages, TextField } from '../../components/ui';
import { activateUser, getUser, suspendUser } from '../../server/users.functions';

export const Route = createFileRoute('/_authed/users')({
  validateSearch: z.object({ id: z.uuid().optional() }),
  component: UsersPage,
});

function UsersPage() {
  const { id } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const hydrated = useHydrated();
  const form = useForm({
    defaultValues: { userId: id ?? '' },
    validators: { onSubmit: z.object({ userId: z.uuid('Enter a valid user ID (UUID)') }) },
    onSubmit: ({ value }) => navigate({ search: { id: value.userId } }),
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Users</h1>
      <Card title="Find a user">
        <form
          className="flex items-end gap-3"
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
                  label="User ID"
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value.trim())}
                  errors={errorMessages(field.state.meta.errors)}
                />
              )}
            </form.Field>
          </div>
          <Button type="submit" disabled={!hydrated}>
            Look up
          </Button>
        </form>
        <p className="mt-2 text-xs text-slate-500">
          Search by phone, email or name needs a list endpoint (planned with the admin directory,
          T-WEB-006).
        </p>
      </Card>
      {id && <UserDetails userId={id} />}
    </div>
  );
}

function UserDetails({ userId }: { userId: string }) {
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

  if (user.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (user.isError) return <Alert>Could not load the user. Try again.</Alert>;
  if (!user.data.ok)
    return <Alert>{describeError(user.data.error.code, user.data.error.message)}</Alert>;

  const u = user.data.user;
  return (
    <Card title={u.displayName}>
      <dl className="mb-6 grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
        <dt className="text-slate-500">Status</dt>
        <dd data-testid="user-status">{u.status}</dd>
        <dt className="text-slate-500">Roles</dt>
        <dd>{u.roles.join(', ') || '—'}</dd>
        <dt className="text-slate-500">Phone</dt>
        <dd>
          {u.phone ?? '—'} {u.phone && (u.phoneVerified ? '(verified)' : '(unverified)')}
        </dd>
        <dt className="text-slate-500">Email</dt>
        <dd>
          {u.email ?? '—'} {u.email && (u.emailVerified ? '(verified)' : '(unverified)')}
        </dd>
        <dt className="text-slate-500">Locked</dt>
        <dd>{u.locked ? 'Yes (too many failed sign-ins)' : 'No'}</dd>
      </dl>
      {action.data && !action.data.ok && (
        <Alert>{describeError(action.data.error.code, action.data.error.message)}</Alert>
      )}
      {u.status === 'ACTIVE' ? (
        <div className="mt-4 flex items-end gap-3">
          <div className="flex-1">
            <TextField
              label="Reason (recorded in the audit log)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <Button
            variant="danger"
            disabled={reason.trim().length < 3 || action.isPending}
            onClick={() => action.mutate('suspend')}
          >
            Suspend
          </Button>
        </div>
      ) : (
        <Button
          className="mt-4"
          disabled={action.isPending}
          onClick={() => action.mutate('activate')}
        >
          Re-activate
        </Button>
      )}
    </Card>
  );
}
