import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { STEP_UP_EVENT, type StepUpMethod } from '../lib/step-up';
import { stepUp } from '../server/step-up.functions';
import { Dialog } from './dialog';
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
    meta: { quiet: true },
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
      <p role="status" className="bg-success-soft px-4 py-3 text-center font-medium text-success">
        {t.stepUp.done}
      </p>
    ) : null;
  }
  const valid = method === 'password' ? value.length > 0 : /^\d{6}$/.test(value.trim());
  return (
    <Dialog kind="box" label={t.stepUp.title} onClose={() => setMethod(null)}>
      <form
        className="space-y-4 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) confirm.mutate();
        }}
      >
        <h2 className="ws-title">{t.stepUp.title}</h2>
        <p className="ws-muted">{t.stepUp.intro}</p>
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
    </Dialog>
  );
}
