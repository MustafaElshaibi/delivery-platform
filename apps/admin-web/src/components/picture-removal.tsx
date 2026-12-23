import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import type { Result } from '../server/merchants.functions';
import { Alert, Button, TextField } from './ui';

/** Deletes a merchant's picture that breaks the rules, after asking for the reason. */
export function PictureRemoval({
  label,
  remove,
  onRemoved,
}: {
  /** Names the picture: "Remove: Logo". */
  label: string;
  remove: (reason: string) => Promise<Result<object>>;
  onRemoved: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const removal = useMutation({
    mutationFn: () => remove(reason.trim()),
    onSuccess: (result) => {
      if (result.ok) onRemoved();
    },
  });
  return (
    <div className="space-y-2">
      {asking ? (
        <form
          className="space-y-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length >= 3) removal.mutate();
          }}
        >
          <TextField
            label={t.storePictures.reason}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="max-w-64 ws-caption text-text-muted">{t.storePictures.explain}</p>
          <div className="flex gap-2">
            <Button
              type="submit"
              variant="danger"
              disabled={!hydrated || removal.isPending || reason.trim().length < 3}
            >
              {t.storePictures.confirm}
            </Button>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              {t.storePictures.cancel}
            </Button>
          </div>
        </form>
      ) : (
        <Button size="sm" variant="ghost" disabled={!hydrated} onClick={() => setAsking(true)}>
          {label}
        </Button>
      )}
      {removal.data && !removal.data.ok && <Alert>{describe(removal.data.error)}</Alert>}
      {removal.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
    </div>
  );
}
