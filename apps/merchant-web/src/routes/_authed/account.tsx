import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { intlLocale } from '../../i18n/locale';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { deviceLabel, passwordErrorField } from '../../lib/account';
import { useHydrated } from '../../lib/use-hydrated';
import {
  changePassword,
  endOtherSessions,
  endSession,
  listSessions,
  newRecoveryCodes,
  turnOffMfa,
} from '../../server/account.functions';

export const Route = createFileRoute('/_authed/account')({ component: AccountPage });

const SESSIONS_KEY = ['my-sessions'];

function AccountPage() {
  const t = useT();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.account.title}</h1>
      <PasswordCard />
      <SecondFactorCard />
      <SessionsCard />
    </div>
  );
}

const EMPTY = { current: '', next: '', repeat: '' };
type Errors = Partial<Record<'current' | 'new' | 'repeat' | 'form', string>>;

/** The passwords live only in this form's state and are cleared once the change is made. */
function PasswordCard() {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const changeFn = useServerFn(changePassword);
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const field = (name: keyof typeof EMPTY) => ({
    type: 'password',
    dir: 'ltr' as const,
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) =>
      setValues((v) => ({ ...v, [name]: e.target.value })),
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setDone(false);
    const invalid: Errors = {};
    if (!values.current) invalid.current = t.account.required;
    if (values.next.length < 10 || values.next.length > 128) invalid.new = t.account.passwordRule;
    if (values.repeat !== values.next) invalid.repeat = t.account.mismatch;
    setErrors(invalid);
    if (Object.keys(invalid).length > 0) return;
    setBusy(true);
    try {
      const result = await changeFn({
        data: { currentPassword: values.current, newPassword: values.next },
      });
      if (!result.ok) {
        const where = passwordErrorField(result.error.code);
        setErrors({
          [where]: where === 'current' ? t.account.currentWrong : describe(result.error),
        });
        return;
      }
      setValues(EMPTY);
      setDone(true);
      await queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
    } finally {
      setBusy(false);
    }
  }

  const listed = (message?: string) => (message ? [message] : []);
  return (
    <Card title={t.account.password}>
      <p className="mb-4 text-sm text-slate-600">{t.account.passwordIntro}</p>
      <form className="max-w-sm space-y-4" noValidate method="post" onSubmit={submit}>
        {errors.form && <Alert>{errors.form}</Alert>}
        {done && (
          <p role="status" className="rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {t.account.passwordChanged}
          </p>
        )}
        <TextField
          label={t.account.currentPassword}
          autoComplete="current-password"
          errors={listed(errors.current)}
          {...field('current')}
        />
        <TextField
          label={t.account.newPassword}
          autoComplete="new-password"
          errors={listed(errors.new)}
          {...field('next')}
        />
        <TextField
          label={t.account.repeatPassword}
          autoComplete="new-password"
          errors={listed(errors.repeat)}
          {...field('repeat')}
        />
        <Button type="submit" disabled={!hydrated || busy}>
          {t.account.changePassword}
        </Button>
      </form>
    </Card>
  );
}

/**
 * Set up, new recovery codes, and turning it off for people it is not required of. The API
 * demands a fresh code for the last two; the shared dialog asks for it.
 */
function SecondFactorCard() {
  const t = useT();
  const describe = useDescribeError();
  const router = useRouter();
  const hydrated = useHydrated();
  const { profile } = Route.useRouteContext();
  const codesFn = useServerFn(newRecoveryCodes);
  const offFn = useServerFn(turnOffMfa);
  const [asked, setAsked] = useState(false);
  const codes = useMutation({ mutationFn: () => codesFn() });
  const off = useMutation({
    mutationFn: () => offFn(),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setAsked(false);
      codes.reset();
      await router.invalidate();
    },
  });
  const failed = [codes.data, off.data].find((r) => r && !r.ok);

  return (
    <Card title={t.account.mfaTitle}>
      {!profile.mfaEnabled ? (
        <>
          <p className="mb-4 text-sm text-slate-600">{t.account.mfaOff}</p>
          <Link to="/mfa/setup" className="text-sm font-medium underline">
            {t.account.mfaSetUp}
          </Link>
        </>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {profile.mfaRequired ? t.account.mfaRequired : t.account.mfaOn}
          </p>
          {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
          {(codes.isError || off.isError) && <Alert>{t.account.loadFailed}</Alert>}
          {codes.data?.ok && (
            <>
              <p className="text-sm text-slate-600">{t.mfa.saveCodesBody}</p>
              <ul
                data-testid="recovery-codes"
                dir="ltr"
                className="grid max-w-sm grid-cols-2 gap-2 font-mono text-sm"
              >
                {codes.data.recoveryCodes.map((code) => (
                  <li key={code} className="rounded bg-slate-100 px-2 py-1">
                    {code}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={!hydrated || codes.isPending}
              onClick={() => codes.mutate()}
            >
              {t.account.newCodes}
            </Button>
            {!profile.mfaRequired && (
              <Button
                type="button"
                variant="danger"
                disabled={!hydrated || off.isPending}
                onClick={() => (asked ? off.mutate() : setAsked(true))}
              >
                {asked ? t.account.mfaTurnOffConfirm : t.account.mfaTurnOff}
              </Button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function SessionsCard() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const listFn = useServerFn(listSessions);
  const endFn = useServerFn(endSession);
  const endOthersFn = useServerFn(endOtherSessions);
  const sessions = useQuery({ queryKey: SESSIONS_KEY, queryFn: () => listFn() });
  const end = useMutation({
    // No id: every session but the present one.
    mutationFn: (sessionId: string | null) =>
      sessionId ? endFn({ data: { sessionId } }) : endOthersFn(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SESSIONS_KEY }),
  });
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  if (sessions.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (sessions.isError) return <Alert>{t.account.loadFailed}</Alert>;
  if (!sessions.data.ok) return <Alert>{describe(sessions.data.error)}</Alert>;
  const list = sessions.data.sessions;

  return (
    <Card title={t.account.devices}>
      <p className="mb-4 text-sm text-slate-600">{t.account.devicesIntro}</p>
      {end.data && !end.data.ok && <Alert>{describe(end.data.error)}</Alert>}
      {end.isError && <Alert>{t.account.loadFailed}</Alert>}
      <ul className="divide-y divide-slate-200" data-testid="sessions">
        {list.map((s) => (
          <li
            key={s.id}
            data-current={s.current}
            className="flex items-center justify-between gap-4 py-3 text-sm"
          >
            <div>
              <p className="font-medium">
                {t.account.apps[s.clientType] ?? s.clientType}
                {deviceLabel(s.userAgent) && (
                  <>
                    {' · '}
                    <bdi>{deviceLabel(s.userAgent)}</bdi>
                  </>
                )}
              </p>
              <p className="text-slate-500">
                {t.account.lastUsed}: <bdi>{when.format(new Date(s.lastRefreshedAt))}</bdi>
                {' · '}
                {t.account.signedIn}: <bdi>{when.format(new Date(s.createdAt))}</bdi>
              </p>
            </div>
            {s.current ? (
              <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                {t.account.thisDevice}
              </span>
            ) : (
              <Button
                type="button"
                variant="ghost"
                disabled={end.isPending}
                onClick={() => end.mutate(s.id)}
              >
                {t.account.endSession}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {list.some((s) => !s.current) && (
        <Button
          type="button"
          variant="danger"
          className="mt-4"
          disabled={end.isPending}
          onClick={() => end.mutate(null)}
        >
          {t.account.endOthers}
        </Button>
      )}
    </Card>
  );
}
