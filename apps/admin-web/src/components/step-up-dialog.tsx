import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { STEP_UP_EVENT, type StepUpMethod } from '../lib/step-up';
import { stepUp } from '../server/step-up.functions';
import { Alert, Button, TextField } from './ui';

/** Asks for a fresh code (or password) after a sensitive action was refused (T-AUTH-018). */
export function StepUpDialog() {
  const t = useT();
  const describe = useDescribeError();
  const stepUpFn = useServerFn(stepUp);
  const [method, setMethod] = useState<StepUpMethod | null>(null);
  const [value, setValue] = useState('');
  const [done, setDone] = useState(false);
  const confirm = useMutation({
    mutationFn: () =>
      stepUpFn({ data: method === 'password' ? { password: value } : { code: value.trim() } }),
    onSuccess: (result) => {
      setValue('');
      if (result.ok) {
        setMethod(null);
        setDone(true);
      }
    },
  });
  const { reset } = confirm;
  useEffect(() => {
    const open = (event: Event) => {
      reset();
      setDone(false);
      setValue('');
      setMethod((event as CustomEvent<StepUpMethod>).detail);
    };
    window.addEventListener(STEP_UP_EVENT, open);
    return () => window.removeEventListener(STEP_UP_EVENT, open);
  }, [reset]);

  if (!method) {
    return done ? (
      <p role="status" className="bg-emerald-50 px-4 py-2 text-center text-sm text-emerald-800">
        {t.stepUp.done}
      </p>
    ) : null;
  }
  const valid = method === 'password' ? value.length > 0 : /^\d{6}$/.test(value.trim());
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-label={t.stepUp.title}
        className="w-full max-w-sm space-y-3 rounded-lg bg-white p-5 shadow-lg"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) confirm.mutate();
        }}
      >
        <h2 className="text-lg font-semibold">{t.stepUp.title}</h2>
        <p className="text-sm text-slate-600">{t.stepUp.intro}</p>
        <TextField
          label={method === 'password' ? t.stepUp.password : t.stepUp.code}
          type={method === 'password' ? 'password' : 'text'}
          inputMode={method === 'password' ? 'text' : 'numeric'}
          autoComplete={method === 'password' ? 'current-password' : 'one-time-code'}
          dir="ltr"
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        {confirm.data && !confirm.data.ok && <Alert>{describe(confirm.data.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setMethod(null)}>
            {t.stepUp.cancel}
          </Button>
          <Button type="submit" disabled={!valid || confirm.isPending}>
            {t.stepUp.confirm}
          </Button>
        </div>
      </form>
    </div>
  );
}
