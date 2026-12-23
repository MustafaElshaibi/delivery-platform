import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useT } from '../i18n/i18n';
import { type StoreView, useStoreCache } from '../lib/branch';
import { storeTile } from '../lib/store-tile';
import { useHydrated } from '../lib/use-hydrated';
import { setStorePicture } from '../server/portal.functions';
import { Icon } from './icon';
import { PicturePicker, usePictureUpload } from './picture-upload';
import { Alert, Button, buttonClass, Card, Waiting } from './ui';

type Slot = 'logo' | 'cover';

/** The branch's logo and cover (T-MERCHANT-008), for everyone who sees the branch. */
export function StorePicturesCard({
  store,
  canEdit,
  awaitingApproval,
}: {
  store: StoreView;
  canEdit: boolean;
  /** A merchant waiting for review may not publish pictures yet (T-MERCHANT-009). */
  awaitingApproval: boolean;
}) {
  const t = useT();
  const editable = canEdit && !awaitingApproval;
  return (
    <Card title={t.pictures.title}>
      <p className="mb-4 ws-body-sm text-text-muted">{t.pictures.intro}</p>
      {canEdit && awaitingApproval && <Waiting>{t.pictures.afterApproval}</Waiting>}
      <div className="grid max-w-lg gap-5">
        <PictureSlot store={store} slot="cover" canEdit={editable} />
        <PictureSlot store={store} slot="logo" canEdit={editable} />
      </div>
    </Card>
  );
}

/** One picture in the shape customers see it: a square logo, a wide cover. */
function PictureSlot({ store, slot, canEdit }: { store: StoreView; slot: Slot; canEdit: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const cache = useStoreCache(store.id);
  const saveFn = useServerFn(setStorePicture);
  const save = useMutation({
    mutationFn: (fileId: string | null) => saveFn({ data: { storeId: store.id, slot, fileId } }),
    onSuccess: (r) => {
      if (r.ok) cache.put(r.value);
    },
  });
  const texts = t.pictures[slot];
  const { busy, progress, preview, error, upload } = usePictureUpload(
    slot === 'logo' ? 'STORE_LOGO' : 'STORE_COVER',
    texts.tooLarge,
    save.mutateAsync,
  );
  const url = slot === 'logo' ? store.logoUrl : store.coverUrl;
  const shown = preview ?? url;
  const shape = slot === 'logo' ? 'size-24' : 'aspect-[2/1] w-full';
  // A refused upload is already told by `error`.
  const refused = save.data && !save.data.ok && save.variables === null ? save.data.error : null;
  return (
    <div
      className={slot === 'logo' ? 'flex flex-wrap items-center gap-4' : 'grid gap-3'}
      data-testid={`store-${slot}`}
    >
      {shown ? (
        <img src={shown} alt={texts.label} className={`${shape} rounded-card object-cover`} />
      ) : (
        <span
          className={`ws-tile ${shape} rounded-card text-deep dark:text-on-accent`}
          title={t.pictures.none}
        >
          <Icon name={storeTile(store.type.icon).icon} />
          <span className="sr-only">{t.pictures.none}</span>
        </span>
      )}
      <div className="grid gap-2">
        <div>
          <h3 className="ws-title-sm">{texts.label}</h3>
          {canEdit && <p className="ws-caption text-text-muted">{texts.hint}</p>}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <PicturePicker
              label={url ? t.pictures.replace : t.pictures.upload}
              name={texts.label}
              className={buttonClass({ variant: 'ghost', size: 'sm' })}
              progress={progress}
              disabled={save.isPending}
              onPick={upload}
            />
            {url && (
              <Button
                variant="quiet"
                size="sm"
                aria-label={`${t.pictures.remove}: ${texts.label}`}
                disabled={!hydrated || busy || save.isPending}
                onClick={() => save.mutate(null)}
              >
                {t.pictures.remove}
              </Button>
            )}
          </div>
        )}
        {error && <Alert>{error}</Alert>}
        {refused && <Alert>{describe(refused)}</Alert>}
        {save.isError && <Alert>{t.pictures.failed}</Alert>}
      </div>
    </div>
  );
}
