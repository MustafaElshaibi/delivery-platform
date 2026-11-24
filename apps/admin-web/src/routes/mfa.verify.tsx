import { useForm } from '@tanstack/react-form';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useHydrated } from '../lib/use-hydrated';
import { Alert, Button, Card, describeError, TextField } from '../components/ui';
import { getAuthState, verifyMfa } from '../server/auth.functions';

export const Route = createFileRoute('/mfa/verify')({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (!state.authenticated) throw redirect({ to: '/login' });
    if (state.mfa !== 'PENDING_VERIFICATION') throw redirect({ to: '/' });
  },
  component: MfaVerifyPage,
});

function MfaVerifyPage() {
  const navigate = useNavigate();
  const verifyFn = useServerFn(verifyMfa);
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useHydrated();

  const form = useForm({
    defaultValues: { value: '' },
    onSubmit: async ({ value }) => {
      setError(null);
      const input = value.value.trim();
      const result = await verifyFn({
        data: useRecovery ? { recoveryCode: input } : { code: input },
      });
      if (!result.ok) return setError(describeError(result.error.code, result.error.message));
      await navigate({ to: '/' });
    },
  });

  return (
    <main className="mx-auto mt-24 max-w-sm px-4">
      <Card title="Two-factor authentication">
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
          <form.Field name="value">
            {(field) => (
              <TextField
                label={useRecovery ? 'Recovery code (xxxxx-xxxxx)' : '6-digit code'}
                autoComplete="one-time-code"
                name={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            )}
          </form.Field>
          <Button type="submit" className="w-full" disabled={!hydrated}>
            Verify
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => setUseRecovery(!useRecovery)}
          >
            {useRecovery ? 'Use authenticator code' : 'Use a recovery code'}
          </Button>
        </form>
      </Card>
    </main>
  );
}
