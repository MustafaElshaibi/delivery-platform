import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../lib/zod';
import { useHydrated } from '../lib/use-hydrated';
import { Alert, Button, Card, errorMessages, TextField } from '../components/ui';
import { LanguageSwitch, useDescribeError, useT } from '../i18n/i18n';
import { getAuthState, login } from '../server/auth.functions';
import { nextStepFor } from '../lib/auth-flow';
import { BrandMark } from '../components/brand-mark';

export const Route = createFileRoute('/login')({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (state.authenticated) throw redirect({ to: nextStepFor(state.mfa) });
  },
  component: LoginPage,
});

function LoginPage() {
  const t = useT();
  const describe = useDescribeError();
  const navigate = useNavigate();
  const loginFn = useServerFn(login);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useHydrated();

  const form = useForm({
    defaultValues: { email: '', password: '' },
    validators: {
      onSubmit: z.object({
        email: z.email(t.common.enterValidEmail),
        password: z.string().min(1, t.login.enterPassword),
      }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await loginFn({ data: value });
      if (!result.ok) {
        setError(describe(result.error));
        return;
      }
      await navigate({ to: nextStepFor(result.mfa) });
    },
  });

  return (
    <main className="mx-auto mt-24 max-w-sm px-4">
      <div className="mb-4">
        <BrandMark size="lg" />
      </div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t.login.title}</h1>
        <LanguageSwitch />
      </div>
      <Card>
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
                label={t.common.email}
                type="email"
                dir="ltr"
                autoComplete="username"
                name={field.name}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                errors={errorMessages(field.state.meta.errors)}
              />
            )}
          </form.Field>
          <form.Field name="password">
            {(field) => (
              <TextField
                label={t.common.password}
                type="password"
                dir="ltr"
                autoComplete="current-password"
                name={field.name}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
                errors={errorMessages(field.state.meta.errors)}
              />
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <Button type="submit" className="w-full" disabled={!hydrated || isSubmitting}>
                {isSubmitting ? t.login.signingIn : t.common.signIn}
              </Button>
            )}
          </form.Subscribe>
        </form>
      </Card>
      <p className="mt-4 text-center text-sm text-slate-600" data-testid="add-your-store">
        {t.login.addStore}
      </p>
      <p className="mt-4 text-center text-sm">
        <Link to="/reset-password" className="underline">
          {t.login.forgot}
        </Link>
      </p>
      <p className="mt-2 text-center text-sm">
        <Link to="/accept-invitation" className="underline">
          {t.login.haveInvitation}
        </Link>
      </p>
    </main>
  );
}
