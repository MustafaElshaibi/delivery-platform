import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { useHydrated } from '../lib/use-hydrated';
import { Alert, Button, Card, describeError, errorMessages, TextField } from '../components/ui';
import { getAuthState, login } from '../server/auth.functions';
import { nextStepFor } from '../lib/auth-flow';

const loginSchema = z.object({
  email: z.email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
});

export const Route = createFileRoute('/login')({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (state.authenticated) throw redirect({ to: nextStepFor(state.mfa) });
  },
  component: LoginPage,
});

function LoginPage() {
  const navigate = useNavigate();
  const loginFn = useServerFn(login);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useHydrated();

  const form = useForm({
    defaultValues: { email: '', password: '' },
    validators: { onSubmit: loginSchema },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await loginFn({ data: value });
      if (!result.ok) {
        setError(describeError(result.error.code, result.error.message));
        return;
      }
      await navigate({ to: nextStepFor(result.mfa) });
    },
  });

  return (
    <main className="mx-auto mt-24 max-w-sm px-4">
      <h1 className="mb-6 text-2xl font-semibold">Merchant portal</h1>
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
                label="Email"
                type="email"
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
                label="Password"
                type="password"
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
                {isSubmitting ? 'Signing in…' : 'Sign in'}
              </Button>
            )}
          </form.Subscribe>
        </form>
      </Card>
      <p className="mt-4 text-center text-sm">
        <Link to="/reset-password" className="underline">
          Forgot your password?
        </Link>
      </p>
      <p className="mt-2 text-center text-sm">
        <Link to="/accept-invitation" className="underline">
          Have an invitation code? Create your account
        </Link>
      </p>
    </main>
  );
}
