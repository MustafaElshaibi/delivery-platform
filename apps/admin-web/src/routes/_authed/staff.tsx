import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Card, describeError, errorMessages, TextField } from '../../components/ui';
import { hasPermission, PLATFORM_ROLE_OPTIONS } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { createStaff } from '../../server/users.functions';

export const Route = createFileRoute('/_authed/staff')({
  // Navigation UX only: the API refuses staff creation without roles.platform.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'roles.platform.manage')) throw redirect({ to: '/' });
  },
  component: StaffPage,
});

const staffSchema = z.object({
  email: z.email('Enter a valid email address'),
  displayName: z.string().trim().min(1, 'Enter a name').max(80),
  role: z.enum(['SUPER_ADMIN', 'OPS_ADMIN', 'FINANCE', 'SUPPORT']),
});

function StaffPage() {
  const createFn = useServerFn(createStaff);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ userId: string; email: string } | null>(null);

  const form = useForm({
    defaultValues: {
      email: '',
      displayName: '',
      role: 'SUPPORT' as z.infer<typeof staffSchema>['role'],
    },
    validators: { onSubmit: staffSchema },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      const result = await createFn({ data: value });
      if (!result.ok) return setError(describeError(result.error.code, result.error.message));
      setCreated({ userId: result.userId, email: value.email });
      formApi.reset();
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Staff</h1>
      {created && (
        <div role="status" className="rounded-md border border-green-200 bg-green-50 p-4 text-sm">
          <p className="font-medium">Account created for {created.email}.</p>
          <p className="mt-1 text-slate-700">
            The account has no password yet. Ask the person to open <strong>Reset password</strong>{' '}
            on the sign-in page and use the code sent to their email. They will set up two-factor
            authentication at first sign-in.
          </p>
          <Link
            to="/users"
            search={{ id: created.userId }}
            className="mt-2 inline-block font-medium underline"
          >
            View account
          </Link>
        </div>
      )}
      <Card title="Create a staff account">
        <form
          className="space-y-4"
          noValidate
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          {error && <Alert>{error}</Alert>}
          <form.Field name="email">
            {(field) => (
              <TextField
                label="Work email"
                type="email"
                name={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                errors={errorMessages(field.state.meta.errors)}
              />
            )}
          </form.Field>
          <form.Field name="displayName">
            {(field) => (
              <TextField
                label="Name"
                name={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                errors={errorMessages(field.state.meta.errors)}
              />
            )}
          </form.Field>
          <form.Field name="role">
            {(field) => (
              <label className="block text-sm">
                <span className="mb-1 block font-medium text-slate-700">Role</span>
                <select
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(staffSchema.shape.role.parse(e.target.value))}
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                >
                  {PLATFORM_ROLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(submitting) => (
              <Button type="submit" disabled={!hydrated || submitting}>
                Create account
              </Button>
            )}
          </form.Subscribe>
        </form>
      </Card>
    </div>
  );
}
