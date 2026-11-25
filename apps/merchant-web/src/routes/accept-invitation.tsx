import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import {
  Alert,
  Button,
  Card,
  describeError,
  errorMessages,
  Notice,
  TextField,
} from '../components/ui';
import { useHydrated } from '../lib/use-hydrated';
import { acceptInvitation } from '../server/portal.functions';

/**
 * Public: a new member creates the account the invitation was issued for (D-022). The code is
 * typed or pasted, or read from the URL fragment (#code=…) — a fragment never reaches a server
 * log or a Referer header — and is removed from the address bar immediately.
 */
export const Route = createFileRoute('/accept-invitation')({ component: AcceptInvitationPage });

const schema = z
  .object({
    token: z.string().trim().min(20, 'Paste the full invitation code'),
    displayName: z.string().trim().min(1, 'Enter your name').max(80),
    password: z.string().min(10, 'Use at least 10 characters'),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords differ' });

function AcceptInvitationPage() {
  const acceptFn = useServerFn(acceptInvitation);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const form = useForm({
    defaultValues: { token: '', displayName: '', password: '', confirm: '' },
    validators: { onSubmit: schema },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await acceptFn({
        data: {
          token: value.token.trim(),
          displayName: value.displayName,
          password: value.password,
        },
      });
      if (!result.ok) return setError(describeError(result.error.code, result.error.message));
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
      <h1 className="mb-6 text-2xl font-semibold">Join a merchant</h1>
      <Card>
        {done ? (
          <div className="space-y-4 text-sm">
            <Notice>Your account is ready.</Notice>
            <Link to="/login" className="font-medium underline">
              Sign in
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
                  label="Invitation code"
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
                  label="Your name"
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
                  label="New password"
                  type="password"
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
                  label="Repeat password"
                  type="password"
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
                  {isSubmitting ? 'Creating account…' : 'Create account'}
                </Button>
              )}
            </form.Subscribe>
            <p className="text-xs text-slate-500">
              The account is created for the email address the invitation was sent to.
            </p>
          </form>
        )}
      </Card>
      <p className="mt-4 text-center text-sm">
        <Link to="/login" className="underline">
          Already have an account? Sign in
        </Link>
      </p>
    </main>
  );
}
