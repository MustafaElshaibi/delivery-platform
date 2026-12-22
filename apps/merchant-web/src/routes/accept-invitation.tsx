import { useForm } from '@tanstack/react-form';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { z } from '../lib/zod';
import { Alert, Button, Card, errorMessages, Notice, TextField } from '../components/ui';
import { LanguageSwitch, useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import {
  acceptInvitation,
  acceptInvitationExisting,
  requestInvitationCode,
} from '../server/portal.functions';

/**
 * Public invitation page (D-022, T-AUTH-019). No membership or session is needed.
 *
 * - **New here:** the invitee creates the account the invitation was issued for.
 * - **Already have an account** (customer, courier, staff, member of another merchant): the
 *   password of that account, then the code the API sends to the invited email. The membership
 *   is granted; the member then signs in as usual.
 *
 * The invitation code is typed or pasted, or read from the URL fragment (#code=…): a fragment
 * never reaches a server log or a Referer header, and it is removed from the address bar at once.
 */
export const Route = createFileRoute('/accept-invitation')({ component: AcceptInvitationPage });

type Mode = 'new' | 'existing';

function AcceptInvitationPage() {
  const t = useT();
  const [mode, setMode] = useState<Mode>('new');
  const [token, setToken] = useState('');
  const [done, setDone] = useState<Mode | null>(null);
  // Why the page switched to "I already have an account" (shown there until the next step).
  const [switchReason, setSwitchReason] = useState<string | null>(null);

  useEffect(() => {
    const code = new URLSearchParams(window.location.hash.slice(1)).get('code');
    if (code) {
      setToken(code);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  return (
    <main className="mx-auto mt-16 max-w-sm px-4">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t.invitation.title}</h1>
        <LanguageSwitch />
      </div>
      <Card>
        {done ? (
          <div className="space-y-4 text-sm">
            <Notice>{done === 'new' ? t.invitation.ready : t.invitation.joined}</Notice>
            <Link to="/login" className="font-medium underline">
              {t.common.signIn}
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1" role="group">
              {(['new', 'existing'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => {
                    setMode(m);
                    setSwitchReason(null);
                  }}
                  className={`rounded px-2 py-1.5 text-sm font-medium ${
                    mode === m ? 'bg-white shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {m === 'new' ? t.invitation.newAccount : t.invitation.existingAccount}
                </button>
              ))}
            </div>
            <TextField
              label={t.invitation.code}
              dir="ltr"
              autoComplete="off"
              name="token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            {mode === 'new' ? (
              <NewAccountForm
                token={token}
                onDone={() => setDone('new')}
                onExistingAccount={(reason) => {
                  setSwitchReason(reason);
                  setMode('existing');
                }}
              />
            ) : (
              <ExistingAccountForm
                token={token}
                initialError={switchReason}
                onDone={() => setDone('existing')}
              />
            )}
          </div>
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

const tokenOk = (token: string) => token.trim().length >= 20;

function NewAccountForm(props: {
  token: string;
  onDone: () => void;
  onExistingAccount: (reason: string) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const acceptFn = useServerFn(acceptInvitation);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);

  const form = useForm({
    defaultValues: { displayName: '', password: '', confirm: '' },
    validators: {
      onSubmit: z
        .object({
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
      if (!tokenOk(props.token)) return setError(t.invitation.pasteFull);
      const result = await acceptFn({
        data: {
          token: props.token.trim(),
          displayName: value.displayName,
          password: value.password,
        },
      });
      if (result.ok) return props.onDone();
      // The email already has an account: accept with it instead (the code is kept).
      if (result.error.code === 'INVITATION_REQUIRES_SIGN_IN') {
        return props.onExistingAccount(describe(result.error));
      }
      setError(describe(result.error));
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
      {error && <Alert>{error}</Alert>}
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
  );
}

function ExistingAccountForm(props: {
  token: string;
  initialError: string | null;
  onDone: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const requestFn = useServerFn(requestInvitationCode);
  const acceptFn = useServerFn(acceptInvitationExisting);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(props.initialError);
  const [password, setPassword] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  async function sendCode() {
    setError(null);
    if (!tokenOk(props.token)) return setError(t.invitation.pasteFull);
    if (!password) return setError(describe({ code: 'INVALID_CREDENTIALS', message: '' }));
    setBusy(true);
    try {
      const result = await requestFn({ data: { token: props.token.trim(), password } });
      if (!result.ok) return setError(describe(result.error));
      setPassword('');
      setCode('');
      setChallengeId(result.value.challengeId);
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    if (!challengeId) return;
    setError(null);
    if (!/^\d{6}$/.test(code.trim())) return setError(t.common.enterSixDigitCode);
    setBusy(true);
    try {
      const result = await acceptFn({
        data: { token: props.token.trim(), challengeId, code: code.trim() },
      });
      if (!result.ok) return setError(describe(result.error));
      props.onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4"
      noValidate
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        void (challengeId ? join() : sendCode());
      }}
    >
      {error && <Alert>{error}</Alert>}
      {challengeId ? (
        <>
          <Notice>{t.invitation.codeSent}</Notice>
          <TextField
            label={t.invitation.emailCode}
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            name="code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <Button type="submit" className="w-full" disabled={!hydrated || busy}>
            {busy ? t.invitation.joining : t.invitation.join}
          </Button>
          <button
            type="button"
            className="text-sm underline"
            onClick={() => {
              setChallengeId(null);
              setError(null);
            }}
          >
            {t.invitation.newCode}
          </button>
        </>
      ) : (
        <>
          <p className="text-sm text-slate-600">{t.invitation.existingIntro}</p>
          <TextField
            label={t.invitation.accountPassword}
            type="password"
            dir="ltr"
            autoComplete="current-password"
            name="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" className="w-full" disabled={!hydrated || busy}>
            {busy ? t.invitation.sendingCode : t.invitation.sendCode}
          </Button>
        </>
      )}
    </form>
  );
}
