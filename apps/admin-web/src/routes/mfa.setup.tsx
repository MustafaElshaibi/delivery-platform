import { useForm } from '@tanstack/react-form';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import { useHydrated } from '../lib/use-hydrated';
import { Alert, Button, Card, describeError, errorMessages, TextField } from '../components/ui';
import { activateMfa, beginMfaEnrollment, getAuthState } from '../server/auth.functions';

export const Route = createFileRoute('/mfa/setup')({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (!state.authenticated) throw redirect({ to: '/login' });
    if (state.mfa !== 'ENROLLMENT_REQUIRED') throw redirect({ to: '/' });
  },
  component: MfaSetupPage,
});

function MfaSetupPage() {
  const begin = useMutation({ mutationFn: useServerFn(beginMfaEnrollment) });
  const activateFn = useServerFn(activateMfa);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useHydrated();

  const form = useForm({
    defaultValues: { code: '' },
    validators: {
      onSubmit: z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await activateFn({ data: value });
      if (!result.ok) return setError(describeError(result.error.code, result.error.message));
      setRecoveryCodes(result.recoveryCodes);
    },
  });

  if (recoveryCodes) {
    return (
      <main className="mx-auto mt-16 max-w-lg px-4">
        <Card title="Save your recovery codes">
          <p className="mb-4 text-sm text-slate-600">
            Each code works once if you lose your authenticator. They are shown only now — store
            them somewhere safe.
          </p>
          <ul
            data-testid="recovery-codes"
            className="mb-6 grid grid-cols-2 gap-2 font-mono text-sm"
          >
            {recoveryCodes.map((code) => (
              <li key={code} className="rounded bg-slate-100 px-2 py-1">
                {code}
              </li>
            ))}
          </ul>
          <Link to="/" className="text-sm font-medium underline">
            I have saved them — continue
          </Link>
        </Card>
      </main>
    );
  }

  const enrollment = begin.data?.ok ? begin.data : null;
  return (
    <main className="mx-auto mt-16 max-w-lg px-4">
      <Card title="Set up two-factor authentication">
        <p className="mb-4 text-sm text-slate-600">
          Platform staff must use an authenticator app (e.g. Google Authenticator, Aegis).
        </p>
        {begin.data && !begin.data.ok && (
          <Alert>{describeError(begin.data.error.code, begin.data.error.message)}</Alert>
        )}
        {!enrollment ? (
          <Button onClick={() => begin.mutate(undefined)} disabled={begin.isPending}>
            {begin.isPending ? 'Preparing…' : 'Start setup'}
          </Button>
        ) : (
          <div className="space-y-4">
            <img src={enrollment.qrDataUrl} alt="Authenticator QR code" className="mx-auto" />
            <p className="text-center text-xs text-slate-500">
              Or enter this key manually:{' '}
              <code data-testid="mfa-secret" className="font-mono">
                {enrollment.secret}
              </code>
            </p>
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
              <form.Field name="code">
                {(field) => (
                  <TextField
                    label="6-digit code from the app"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    name={field.name}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value.trim())}
                    errors={errorMessages(field.state.meta.errors)}
                  />
                )}
              </form.Field>
              <form.Subscribe selector={(s) => s.isSubmitting}>
                {(submitting) => (
                  <Button type="submit" disabled={!hydrated || submitting}>
                    Activate
                  </Button>
                )}
              </form.Subscribe>
            </form>
          </div>
        )}
      </Card>
    </main>
  );
}
