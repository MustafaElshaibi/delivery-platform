import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Card, errorMessages, Notice, TextField } from '../components/ui';
import { LanguageSwitch, useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { acceptInvitation } from '../server/portal.functions';

/**
 * Public: a new member creates the account the invitation was issued for (D-022). The code is
 * typed or pasted, or read from the URL fragment (#code=…) — a fragment never reaches a server
 * log or a Referer header — and is removed from the address bar immediately.
 */
export const Route = createFileRoute('/accept-invitation')({ component: AcceptInvitationPage });

function AcceptInvitationPage() {
  const t = useT();
  const describe = useDescribeError();
  const acceptFn = useServerFn(acceptInvitation);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const form = useForm({
    defaultValues: { token: '', displayName: '', password: '', confirm: '' },
    validators: {
      onSubmit: z
        .object({
          token: z.string().trim().min(20, t.invitation.pasteFull),
          displayName: z.string().trim().min(1, t.invitation.enterName).max(80),
          password: z.string().min(10, t.common.atLeast10),
          confirm: z.string(),
        })
        .refine((v) => v.password === v.confirm, {
          path: ['confirm'],
          message: t.common.passwordsDiffer,
        }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await acceptFn({
        data: {
          token: value.token.trim(),
          displayName: value.displayName,
          password: value.password,
        },
      });
      if (!result.ok) return setError(describe(result.error));
      setDone(true);
    },
  });

  useEffect(() => {
    const code = new URLSearchParams(window.location.hash.slice(1)).get('code');
    if (code) {
      form.setFieldValue('token', code);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [form]);

  return (
    <main className="mx-auto mt-16 max-w-sm px-4">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t.invitation.title}</h1>
        <LanguageSwitch />
      </div>
      <Card>
        {done ? (
          <div className="space-y-4 text-sm">
            <Notice>{t.invitation.ready}</Notice>
            <Link to="/login" className="font-medium underline">
              {t.common.signIn}
            </Link>
          </div>
        ) : (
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
            <form.Field name="token">
              {(field) => (
                <TextField
                  label={t.invitation.code}
                  dir="ltr"
                  autoComplete="off"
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
                  label={t.invitation.yourName}
                  autoComplete="name"
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  errors={errorMessages(field.state.meta.errors)}
                />
              )}
            </form.Field>
            <form.Field name="password">
              {(field) => (
                <TextField
                  label={t.common.newPassword}
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  errors={errorMessages(field.state.meta.errors)}
                />
              )}
            </form.Field>
            <form.Field name="confirm">
              {(field) => (
                <TextField
                  label={t.invitation.repeatPassword}
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  name={field.name}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  errors={errorMessages(field.state.meta.errors)}
                />
              )}
            </form.Field>
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" className="w-full" disabled={!hydrated || isSubmitting}>
                  {isSubmitting ? t.invitation.creating : t.invitation.create}
                </Button>
              )}
            </form.Subscribe>
            <p className="text-xs text-slate-500">{t.invitation.forEmail}</p>
          </form>
        )}
      </Card>
      <p className="mt-4 text-center text-sm">
        <Link to="/login" className="underline">
          {t.invitation.haveAccount}
        </Link>
      </p>
    </main>
  );
}
