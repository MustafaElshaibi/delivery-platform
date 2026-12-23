import type { components } from '@dp/api-client';
import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { removeStorePicture } from '../server/merchants.functions';
import { Alert, Button, TextField } from './ui';

type Store = components['schemas']['StoreDto'];
type Slot = 'logo' | 'cover';

/** A branch's logo and cover as staff see them; one that breaks the rules is removed here. */
export function StorePictures({ store, onChanged }: { store: Store; onChanged: () => void }) {
  if (!store.logoUrl && !store.coverUrl) return null;
  return (
    <div className="mt-2 flex flex-wrap items-start gap-4" data-testid="store-pictures">
      {(['logo', 'cover'] as const).map((slot) => {
        const url = slot === 'logo' ? store.logoUrl : store.coverUrl;
        const fileId = slot === 'logo' ? store.logoFileId : store.coverFileId;
        return url && fileId ? (
          <Picture
            key={fileId}
            storeId={store.id}
            slot={slot}
            url={url}
            fileId={fileId}
            onChanged={onChanged}
          />
        ) : null;
      })}
    </div>
  );
}

function Picture({
  storeId,
  slot,
  url,
  fileId,
  onChanged,
}: {
  storeId: string;
  slot: Slot;
  url: string;
  fileId: string;
  onChanged: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const removeFn = useServerFn(removeStorePicture);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const removal = useMutation({
    mutationFn: () => removeFn({ data: { storeId, slot, fileId, reason } }),
    onSuccess: onChanged,
  });
  const label = t.storePictures[slot];
  return (
    <div className="space-y-2" data-testid={`store-picture-${slot}`}>
      <img
        src={url}
        alt={label}
        className={`${slot === 'logo' ? 'w-16' : 'w-48'} h-16 rounded border border-slate-200 object-cover`}
      />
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
          <p className="max-w-64 text-xs text-slate-500">{t.storePictures.explain}</p>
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
        <button
          type="button"
          className="text-xs text-red-700 underline"
          disabled={!hydrated}
          onClick={() => setAsking(true)}
        >
          {t.storePictures.remove(label)}
        </button>
      )}
      {removal.data && !removal.data.ok && <Alert>{describe(removal.data.error)}</Alert>}
    </div>
  );
}
