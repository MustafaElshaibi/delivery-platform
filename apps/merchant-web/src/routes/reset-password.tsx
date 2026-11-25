import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Card, describeError, errorMessages, TextField } from '../components/ui';
import { useHydrated } from '../lib/use-hydrated';
import { confirmPasswordReset, requestPasswordReset } from '../server/password-reset.functions';

export const Route = createFileRoute('/reset-password')({
  component: ResetPasswordPage,
});

/** Forgot password (code sent by email). New members create their password when accepting an invitation. */
function ResetPasswordPage() {
  const [requestId, setRequestId] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  return (
    <main className="mx-auto mt-24 max-w-sm px-4">
      <h1 className="mb-6 text-2xl font-semibold">Reset password</h1>
      <Card>
        {done ? (
          <div className="space-y-4 text-sm">
            <p role="status">
              Your password has been set. All your previous sessions were signed out.
            </p>
            <Link to="/login" className="font-medium underline">
              Sign in
            </Link>
          </div>
        ) : requestId ? (
          <ConfirmStep requestId={requestId} onDone={() => setDone(true)} />
        ) : (
          <RequestStep onRequested={setRequestId} />
        )}
      </Card>
      <p className="mt-4 text-center text-sm">
        <Link to="/login" className="underline">
          Back to sign in
        </Link>
      </p>
    </main>
  );
}

function RequestStep({ onRequested }: { onRequested: (requestId: string) => void }) {
  const requestFn = useServerFn(requestPasswordReset);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { email: '' },
    validators: { onSubmit: z.object({ email: z.email('Enter a valid email address') }) },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await requestFn({ data: value });
      if (!result.ok) return setError(describeError(result.error.code, result.error.message));
      onRequested(result.requestId);
    },
  });
  return (
    <form
      className="space-y-4"
      noValidate
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <p className="text-sm text-slate-600">
        Enter your account email. If an account exists, we send a 6-digit code to it.
      </p>
      {error && <Alert>{error}</Alert>}
      <form.Field name="email">
        {(field) => (
          <TextField
            label="Email"
            type="email"
            autoComplete="username"
            name={field.name}
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            errors={errorMessages(field.state.meta.errors)}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(submitting) => (
          <Button type="submit" className="w-full" disabled={!hydrated || submitting}>
            Send code
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

const confirmSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
    newPassword: z.string().min(10, 'At least 10 characters'),
    confirm: z.string(),
  })
  .refine((v) => v.newPassword === v.confirm, {
    message: 'The passwords do not match',
    path: ['confirm'],
  });

function ConfirmStep({ requestId, onDone }: { requestId: string; onDone: () => void }) {
  const confirmFn = useServerFn(confirmPasswordReset);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { code: '', newPassword: '', confirm: '' },
    validators: { onSubmit: confirmSchema },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await confirmFn({
        data: { requestId, code: value.code, newPassword: value.newPassword },
      });
      if (!result.ok) return setError(describeError(result.error.code, result.error.message));
      onDone();
    },
  });
  return (
    <form
      className="space-y-4"
      noValidate
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <p className="text-sm text-slate-600">
        If an account exists for that email, a code is on its way. It expires in 10 minutes.
      </p>
      {error && <Alert>{error}</Alert>}
      <form.Field name="code">
        {(field) => (
          <TextField
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            name={field.name}
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value.trim())}
            errors={errorMessages(field.state.meta.errors)}
          />
        )}
      </form.Field>
      <form.Field name="newPassword">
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
            label="Repeat new password"
            type="password"
            autoComplete="new-password"
            name={field.name}
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            errors={errorMessages(field.state.meta.errors)}
          />
        )}
      </form.Field>
      <p className="text-xs text-slate-500">
        At least 10 characters. A long passphrase is best; common passwords are refused.
      </p>
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(submitting) => (
          <Button type="submit" className="w-full" disabled={!hydrated || submitting}>
            Set password
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}
