import type { components } from '@dp/api-client';
import { useServerFn } from '@tanstack/react-start';
import { useT } from '../i18n/i18n';
import { removeStorePicture } from '../server/merchants.functions';
import { PictureRemoval } from './picture-removal';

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
  const removeFn = useServerFn(removeStorePicture);
  const label = t.storePictures[slot];
  return (
    <div className="space-y-2" data-testid={`store-picture-${slot}`}>
      <img
        src={url}
        alt={label}
        className={`${slot === 'logo' ? 'w-16' : 'w-48'} h-16 rounded-control border border-border bg-white object-cover`}
      />
      <PictureRemoval
        label={t.storePictures.remove(label)}
        remove={(reason) => removeFn({ data: { storeId, slot, fileId, reason } })}
        onRemoved={onChanged}
      />
    </div>
  );
}
