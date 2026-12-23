import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { listProductPictures, takeDownPicture } from '../server/pictures.functions';
import { Alert, Button, Card, Loading, Notice, TextField } from './ui';

type Store = Pick<
  components['schemas']['StoreDto'],
  'id' | 'name' | 'logoFileId' | 'logoUrl' | 'coverFileId' | 'coverUrl'
>;
interface Picture {
  fileId: string;
  url: string;
  name: string;
}

/**
 * What customers see of a branch: its logo, its cover and its products' pictures. Staff take an
 * unsuitable one down with a reason; it is deleted everywhere, so there is no undo.
 */
export function PicturesCard({
  store,
  onChanged,
  onClose,
}: {
  store: Store;
  /** Reloads the branch, whose logo and cover come from the page. */
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const p = t.pictures;
  const ar = useLocale() === 'ar';
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const listFn = useServerFn(listProductPictures);
  const removeFn = useServerFn(takeDownPicture);
  const key = ['product-pictures', store.id];
  const products = useQuery({
    queryKey: key,
    queryFn: () => listFn({ data: { storeId: store.id } }),
    staleTime: 0,
  });
  const [chosen, setChosen] = useState<Picture | null>(null);
  const [reason, setReason] = useState('');
  const remove = useMutation({
    mutationFn: (picture: Picture) => removeFn({ data: { fileId: picture.fileId, reason } }),
    // Reloaded also after a refusal: the branch or a colleague may have removed it meanwhile.
    onSuccess: async (result) => {
      if (result.ok) {
        setChosen(null);
        setReason('');
      }
      await Promise.all([queryClient.invalidateQueries({ queryKey: key }), onChanged()]);
    },
  });

  const pictures: Picture[] = [
    ...(store.logoFileId && store.logoUrl
      ? [{ fileId: store.logoFileId, url: store.logoUrl, name: p.logo }]
      : []),
    ...(store.coverFileId && store.coverUrl
      ? [{ fileId: store.coverFileId, url: store.coverUrl, name: p.cover }]
      : []),
    ...(products.data?.ok
      ? products.data.value.map(({ fileId, url, name, nameAr }) => ({
          fileId,
          url,
          name: (ar && nameAr) || name,
        }))
      : []),
  ];

  return (
    <Card title={p.title(store.name)}>
      <p className="mb-4 ws-body-sm text-text-muted">{p.intro}</p>
      {products.isPending && <Loading>{t.common.loading}</Loading>}
      {products.data && !products.data.ok && <Alert>{describe(products.data.error)}</Alert>}
      {products.data?.ok && pictures.length === 0 && (
        <p className="ws-body-sm text-text-muted" data-testid="no-pictures">
          {p.none}
        </p>
      )}
      {pictures.length > 0 && (
        <ul
          className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-4"
          data-testid="pictures"
        >
          {pictures.map((picture) => (
            <li key={`${picture.fileId}-${picture.name}`} className="space-y-2 ws-body-sm">
              <img
                src={picture.url}
                alt={picture.name}
                loading="lazy"
                className={`aspect-square w-full rounded-card border border-border bg-white object-contain ${
                  chosen?.fileId === picture.fileId ? 'outline-3 outline-primary' : ''
                }`}
              />
              <p className="line-clamp-2">
                <bdi>{picture.name}</bdi>
              </p>
              <Button
                size="sm"
                variant="ghost"
                aria-label={p.removeNamed(picture.name)}
                disabled={!hydrated || remove.isPending}
                onClick={() => {
                  remove.reset();
                  setChosen(picture);
                }}
              >
                {p.remove}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 space-y-3">
        {remove.data?.ok && <Notice>{p.removed}</Notice>}
        {remove.data && !remove.data.ok && <Alert>{describe(remove.data.error)}</Alert>}
        {remove.isError && <Alert>{p.failed}</Alert>}
        {chosen && (
          // In view however many pictures there are.
          <form
            className="sticky bottom-0 flex flex-wrap items-end gap-3 bg-surface py-3"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim().length >= 3 && !remove.isPending) remove.mutate(chosen);
            }}
          >
            <p className="basis-full ws-body-sm font-medium">{p.confirm(chosen.name)}</p>
            <div className="min-w-64 flex-1">
              <TextField
                label={p.reason}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <Button
              type="submit"
              variant="danger"
              disabled={remove.isPending || reason.trim().length < 3}
            >
              {p.removeForGood}
            </Button>
            <Button variant="ghost" onClick={() => setChosen(null)}>
              {p.keep}
            </Button>
          </form>
        )}
        <Button variant="ghost" onClick={onClose}>
          {p.close}
        </Button>
      </div>
    </Card>
  );
}
