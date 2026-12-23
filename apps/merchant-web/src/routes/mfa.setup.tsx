import { useForm } from '@tanstack/react-form';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../lib/zod';
import { useHydrated } from '../lib/use-hydrated';
import { StepUpDialog } from '../components/step-up-dialog';
import { Alert, Button, Card, errorMessages, TextField } from '../components/ui';
import { useDescribeError, useT } from '../i18n/i18n';
import { askStepUp } from '../lib/step-up';
import { activateMfa, beginMfaEnrollment, getAuthState } from '../server/auth.functions';

export const Route = createFileRoute('/mfa/setup')({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (!state.authenticated) throw redirect({ to: '/login' });
    // Required for owners; offered to everyone else who has no second factor yet.
    const offered =
      state.mfa === 'ENROLLMENT_REQUIRED' ||
      (state.mfa === 'SATISFIED' && !state.profile.mfaEnabled);
    if (!offered) throw redirect({ to: '/' });
  },
  component: MfaSetupPage,
});

function MfaSetupPage() {
  const t = useT();
  const describe = useDescribeError();
  const begin = useMutation({ mutationFn: useServerFn(beginMfaEnrollment) });
  const activateFn = useServerFn(activateMfa);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useHydrated();
  // Offered ticked: whoever turns MFA on usually wants older sign-ins gone (ASVS 7.4.3).
  const [endOthers, setEndOthers] = useState(true);

  const form = useForm({
    defaultValues: { code: '' },
    validators: {
      onSubmit: z.object({ code: z.string().regex(/^\d{6}$/, t.common.enterSixDigitCode) }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await activateFn({ data: { ...value, endOtherSessions: endOthers } });
      if (!result.ok) {
        // Not a react-query mutation, so the router does not open the dialog by itself.
        askStepUp(result);
        return setError(describe(result.error));
      }
      setRecoveryCodes(result.recoveryCodes);
    },
  });

  if (recoveryCodes) {
    return (
      <main className="mx-auto mt-16 max-w-lg px-4">
        <Card title={t.mfa.saveCodesTitle}>
          <p className="mb-4 text-sm text-slate-600">{t.mfa.saveCodesBody}</p>
          <ul
            data-testid="recovery-codes"
            dir="ltr"
            className="mb-6 grid grid-cols-2 gap-2 font-mono text-sm"
          >
            {recoveryCodes.map((code) => (
              <li key={code} className="rounded bg-slate-100 px-2 py-1">
                {code}
              </li>
            ))}
          </ul>
          <Link to="/" className="text-sm font-medium underline">
            {t.mfa.savedContinue}
          </Link>
        </Card>
      </main>
    );
  }

  const enrollment = begin.data?.ok ? begin.data : null;
  return (
    <main className="mx-auto mt-16 max-w-lg px-4">
      {/* Enrolment needs a recent sign-in (D-061b); this page is outside the signed-in layout. */}
      <StepUpDialog />
      <Card title={t.mfa.setupTitle}>
        <p className="mb-4 text-sm text-slate-600">{t.mfa.setupBody}</p>
        {begin.data && !begin.data.ok && <Alert>{describe(begin.data.error)}</Alert>}
        {!enrollment ? (
          <Button onClick={() => begin.mutate(undefined)} disabled={begin.isPending}>
            {begin.isPending ? t.mfa.preparing : t.mfa.startSetup}
          </Button>
        ) : (
          <div className="space-y-4">
            <img src={enrollment.qrDataUrl} alt={t.mfa.qrAlt} className="mx-auto" />
            <p className="text-center text-xs text-slate-500">
              {t.mfa.manualKey}{' '}
              <code data-testid="mfa-secret" dir="ltr" className="font-mono">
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
                    label={t.mfa.codeFromApp}
                    inputMode="numeric"
                    dir="ltr"
                    autoComplete="one-time-code"
                    name={field.name}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value.trim())}
                    errors={errorMessages(field.state.meta.errors)}
                  />
                )}
              </form.Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={endOthers}
                  onChange={(e) => setEndOthers(e.target.checked)}
                />
                {t.account.endOthersOnMfa}
              </label>
              <form.Subscribe selector={(s) => s.isSubmitting}>
                {(submitting) => (
                  <Button type="submit" disabled={!hydrated || submitting}>
                    {t.mfa.activate}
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
