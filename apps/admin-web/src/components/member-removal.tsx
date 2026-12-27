import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { removeMember } from '../server/merchants.functions';
import { Dialog } from './dialog';
import { Alert, Button } from './ui';

/** Takes a person out of a merchant's team, after a question (T-WEB-021). */
export function MemberRemoval({
  merchantId,
  member,
  onRemoved,
}: {
  merchantId: string;
  member: { id: string; displayName: string };
  onRemoved: () => Promise<void>;
}) {
  const t = useT();
  const s = t.storeSettings;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const removeFn = useServerFn(removeMember);
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () => removeFn({ data: { merchantId, memberId: member.id } }),
    onSuccess: async (r) => {
      if (!r.ok) {
        // A fresh code may be asked for now, in a box of its own; the reason stays beside the name.
        setOpen(false);
        return;
      }
      setOpen(false);
      await onRemoved();
    },
    onError: () => setOpen(false),
  });
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={!hydrated}
        aria-label={s.removeMemberOf(member.displayName)}
        onClick={() => {
          remove.reset();
          setOpen(true);
        }}
      >
        {s.removeMember}
      </Button>
      {remove.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
      {remove.data && !remove.data.ok && <Alert>{describe(remove.data.error)}</Alert>}
      {open && (
        <Dialog kind="box" label={s.removeTitle} onClose={() => setOpen(false)}>
          <div className="space-y-4 p-6">
            <h2 className="ws-title">{s.removeTitle}</h2>
            <p>{s.removeText(member.displayName)}</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" autoFocus onClick={() => setOpen(false)}>
                {t.common.cancel}
              </Button>
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
                {s.removeConfirm}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
