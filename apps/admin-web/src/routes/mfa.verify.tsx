import { useForm } from '@tanstack/react-form';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { recoveryCodeOf } from '../lib/recovery-code';
import { useHydrated } from '../lib/use-hydrated';
import { AuthPage } from '../components/auth-page';
import { Alert, Button, Card, TextField } from '../components/ui';
import { useDescribeError, useT } from '../i18n/i18n';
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
  const t = useT();
  const describe = useDescribeError();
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
        data: useRecovery ? { recoveryCode: recoveryCodeOf(input) ?? input } : { code: input },
      });
      if (!result.ok) return setError(describe(result.error));
      await navigate({ to: '/' });
    },
  });

  return (
    <AuthPage title={t.mfa.verifyTitle}>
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
          <form.Field name="value">
            {(field) => (
              <TextField
                label={useRecovery ? t.mfa.recoveryCode : t.common.sixDigitCode}
                dir="ltr"
                autoComplete="one-time-code"
                name={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            )}
          </form.Field>
          <Button type="submit" className="w-full" disabled={!hydrated}>
            {t.mfa.verify}
          </Button>
          <Button
            type="button"
            variant="quiet"
            className="w-full"
            onClick={() => setUseRecovery(!useRecovery)}
          >
            {useRecovery ? t.mfa.useAuthenticator : t.mfa.useRecovery}
          </Button>
        </form>
      </Card>
    </AuthPage>
  );
}
