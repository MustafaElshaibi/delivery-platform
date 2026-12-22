import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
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
} from '../../server/account.functions';

export const Route = createFileRoute('/_authed/account')({ component: AccountPage });

const SESSIONS_KEY = ['my-sessions'];

function AccountPage() {
  const t = useT();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.account.title}</h1>
      <PasswordCard />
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
