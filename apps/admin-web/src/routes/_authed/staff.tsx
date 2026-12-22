import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Button, Card, errorMessages, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission, PLATFORM_ROLES } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { createStaff } from '../../server/users.functions';

export const Route = createFileRoute('/_authed/staff')({
  // Navigation UX only: the API refuses staff creation without roles.platform.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'roles.platform.manage')) throw redirect({ to: '/' });
  },
  component: StaffPage,
});

const roleSchema = z.enum(PLATFORM_ROLES);
type StaffRole = z.infer<typeof roleSchema>;

function StaffPage() {
  const t = useT();
  const describe = useDescribeError();
  const createFn = useServerFn(createStaff);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ userId: string; email: string } | null>(null);

  const form = useForm({
    defaultValues: { email: '', displayName: '', role: 'SUPPORT' as StaffRole },
    validators: {
      onSubmit: z.object({
        email: z.email(t.common.enterValidEmail),
        displayName: z.string().trim().min(1, t.staff.enterName).max(80),
        role: roleSchema,
      }),
    },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      const result = await createFn({ data: value });
      if (!result.ok) return setError(describe(result.error));
      setCreated({ userId: result.userId, email: value.email });
      formApi.reset();
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.staff.title}</h1>
      {created && (
        <div role="status" className="rounded-md border border-green-200 bg-green-50 p-4 text-sm">
          <p className="font-medium">{t.staff.created(created.email)}</p>
          <p className="mt-1 text-slate-700">{t.staff.noPasswordYet}</p>
          <Link
            to="/users"
            search={{ id: created.userId }}
            className="mt-2 inline-block font-medium underline"
          >
            {t.staff.viewAccount}
          </Link>
        </div>
      )}
      <Card title={t.staff.createTitle}>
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
                label={t.staff.workEmail}
                type="email"
                dir="ltr"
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
                label={t.common.name}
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
                <span className="mb-1 block font-medium text-slate-700">{t.staff.role}</span>
                <select
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(roleSchema.parse(e.target.value))}
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                >
                  {PLATFORM_ROLES.map((role) => (
                    <option key={role} value={role}>
                      {t.roleHelp[role] ?? role}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(submitting) => (
              <Button type="submit" disabled={!hydrated || submitting}>
                {t.staff.createAccount}
              </Button>
            )}
          </form.Subscribe>
        </form>
      </Card>
    </div>
  );
}
