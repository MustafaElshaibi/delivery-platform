import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { type StoreView, useStoreCache } from '../lib/branch';
import { PICTURE_TYPES, type PictureType, pictureProblem, putPicture } from '../lib/picture';
import { useHydrated } from '../lib/use-hydrated';
import { completeUpload, startPictureUpload } from '../server/files.functions';
import { setStorePicture } from '../server/portal.functions';
import { Alert, Card } from './ui';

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
      <p className="mb-4 text-sm text-slate-600">{t.pictures.intro}</p>
      {canEdit && awaitingApproval && (
        <p className="mb-4 text-sm text-amber-700">{t.pictures.afterApproval}</p>
      )}
      <div className="flex flex-wrap items-start gap-8">
        <PictureSlot store={store} slot="logo" canEdit={editable} />
        <PictureSlot store={store} slot="cover" canEdit={editable} />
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
  const startFn = useServerFn(startPictureUpload);
  const completeFn = useServerFn(completeUpload);
  const saveFn = useServerFn(setStorePicture);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const texts = t.pictures[slot];
  const url = slot === 'logo' ? store.logoUrl : store.coverUrl;
  const shape = slot === 'logo' ? 'h-24 w-24' : 'aspect-[5/2] w-72 max-w-full';

  async function save(fileId: string | null) {
    const saved = await saveFn({ data: { storeId: store.id, slot, fileId } });
    if (!saved.ok) return setError(describe(saved.error));
    cache.put(saved.value);
  }

  async function run(work: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch {
      setError(t.pictures.failed);
    } finally {
      setBusy(false);
      setProgress(null);
      setPreview(null);
    }
  }

  function upload(file: File) {
    const purpose = slot === 'logo' ? 'STORE_LOGO' : 'STORE_COVER';
    const problem = pictureProblem(purpose, file);
    if (problem === 'type') return setError(t.pictures.wrongType);
    if (problem === 'size') return setError(texts.tooLarge);
    void run(async () => {
      setPreview(URL.createObjectURL(file));
      setProgress(0);
      const ticket = await startFn({
        data: {
          purpose,
          contentType: file.type as PictureType,
          sizeBytes: file.size,
          fileName: file.name,
        },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      const stored = await putPicture(
        ticket.value.uploadUrl,
        ticket.value.headers['Content-Type'],
        file,
        setProgress,
      );
      if (!stored) return setError(t.pictures.failed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      await save(done.value.id);
    });
  }

  const shown = preview ?? url;
  return (
    <div className="space-y-2" data-testid={`store-${slot}`}>
      <h3 className="text-sm font-medium text-slate-700">{texts.label}</h3>
      {shown ? (
        <img
          src={shown}
          alt={texts.label}
          className={`${shape} rounded-lg border border-slate-200 object-cover`}
        />
      ) : (
        <span
          className={`${shape} flex items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-400`}
        >
          {t.pictures.none}
        </span>
      )}
      <p className="max-w-72 text-xs text-slate-500">{texts.hint}</p>
      {canEdit && (
        <div className="flex gap-4 text-sm">
          <label className="cursor-pointer underline">
            {url ? t.pictures.replace : t.pictures.upload}
            <input
              type="file"
              className="sr-only"
              aria-label={`${t.pictures.upload}: ${texts.label}`}
              accept={PICTURE_TYPES.join(',')}
              disabled={!hydrated || busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) upload(file);
                e.target.value = '';
              }}
            />
          </label>
          {url && (
            <button
              type="button"
              className="text-slate-500 underline"
              aria-label={`${t.pictures.remove}: ${texts.label}`}
              disabled={!hydrated || busy}
              onClick={() => void run(() => save(null))}
            >
              {t.pictures.remove}
            </button>
          )}
        </div>
      )}
      {progress !== null && (
        <p role="status" className="text-xs text-slate-600">
          <progress max={100} value={progress} className="block w-48" />
          {t.pictures.uploading(progress)}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
