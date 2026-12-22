import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../lib/zod';
import { Alert, Button, Card, errorMessages, TextField } from '../components/ui';
import { LanguageSwitch, useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { confirmPasswordReset, requestPasswordReset } from '../server/password-reset.functions';
import { BrandMark } from '../components/brand-mark';

export const Route = createFileRoute('/reset-password')({
  component: ResetPasswordPage,
});

/** Forgot password (code sent by email). New members create their password when accepting an invitation. */
function ResetPasswordPage() {
  const t = useT();
  const [requestId, setRequestId] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  return (
    <main className="mx-auto mt-24 max-w-sm px-4">
      <div className="mb-4">
        <BrandMark size="lg" />
      </div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t.reset.title}</h1>
        <LanguageSwitch />
      </div>
      <Card>
        {done ? (
          <div className="space-y-4 text-sm">
            <p role="status">{t.reset.done}</p>
            <Link to="/login" className="font-medium underline">
              {t.common.signIn}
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
          {t.common.backToSignIn}
        </Link>
      </p>
    </main>
  );
}

function RequestStep({ onRequested }: { onRequested: (requestId: string) => void }) {
  const t = useT();
  const describe = useDescribeError();
  const requestFn = useServerFn(requestPasswordReset);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { email: '' },
    validators: { onSubmit: z.object({ email: z.email(t.common.enterValidEmail) }) },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await requestFn({ data: value });
      if (!result.ok) return setError(describe(result.error));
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
      <p className="text-sm text-slate-600">{t.reset.requestIntro}</p>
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
            onChange={(e) => field.handleChange(e.target.value)}
            errors={errorMessages(field.state.meta.errors)}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(submitting) => (
          <Button type="submit" className="w-full" disabled={!hydrated || submitting}>
            {t.reset.sendCode}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

function ConfirmStep({ requestId, onDone }: { requestId: string; onDone: () => void }) {
  const t = useT();
  const describe = useDescribeError();
  const confirmFn = useServerFn(confirmPasswordReset);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { code: '', newPassword: '', confirm: '' },
    validators: {
      onSubmit: z
        .object({
          code: z.string().regex(/^\d{6}$/, t.common.enterSixDigitCode),
          newPassword: z.string().min(10, t.common.atLeast10),
          confirm: z.string(),
        })
        .refine((v) => v.newPassword === v.confirm, {
          message: t.common.passwordsDiffer,
          path: ['confirm'],
        }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      const result = await confirmFn({
        data: { requestId, code: value.code, newPassword: value.newPassword },
      });
      if (!result.ok) return setError(describe(result.error));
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
      <p className="text-sm text-slate-600">{t.reset.confirmIntro}</p>
      {error && <Alert>{error}</Alert>}
      <form.Field name="code">
        {(field) => (
          <TextField
            label={t.common.sixDigitCode}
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
      <form.Field name="newPassword">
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
            label={t.reset.repeatPassword}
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
      <p className="text-xs text-slate-500">{t.reset.passwordHint}</p>
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(submitting) => (
          <Button type="submit" className="w-full" disabled={!hydrated || submitting}>
            {t.reset.setPassword}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}
