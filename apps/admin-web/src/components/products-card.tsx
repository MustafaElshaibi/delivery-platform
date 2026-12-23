import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import {
  listStoreProducts,
  removeProductPicture,
  setPrescriptionMark,
} from '../server/merchants.functions';
import { PictureRemoval } from './picture-removal';
import { ProductList } from './product-list';
import { Alert, Button, Card, CheckField, Notice, TextField } from './ui';

/** Staff review of a branch's products, also before it opens, and the prescription mark (D-069). */
export function ProductsCard({
  storeId,
  storeName,
  onClose,
}: {
  storeId: string;
  storeName: string;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const listFn = useServerFn(listStoreProducts);
  const markFn = useServerFn(setPrescriptionMark);
  const removeFn = useServerFn(removeProductPicture);
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [onlyMarked, setOnlyMarked] = useState(false);
  const key = ['store-products', storeId];
  const list = useInfiniteQuery({
    queryKey: [...key, q, onlyMarked],
    queryFn: ({ pageParam }) =>
      listFn({
        data: {
          storeId,
          ...(q ? { q } : {}),
          ...(onlyMarked ? { onlyMarked } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.ok ? (last.nextCursor ?? undefined) : undefined),
  });
  const change = useMutation({
    mutationFn: (input: { productId: string; required: boolean; reason: string }) =>
      markFn({ data: { storeId, ...input } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const failed = list.data?.pages.find((p) => !p.ok);
  const products = (list.data?.pages ?? []).flatMap((p) => (p.ok ? p.products : []));

  return (
    <Card title={`${t.products.title}: ${storeName}`}>
      <div className="space-y-3 ws-body-sm" data-testid="store-products">
        <p className="text-text-muted">{t.products.explain}</p>
        <form
          className="flex flex-wrap items-end gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setQ(draft.trim());
          }}
        >
          <div className="min-w-64 flex-1">
            <TextField
              label={t.products.search}
              value={draft}
              maxLength={80}
              onChange={(e) => setDraft(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={!hydrated}>
            {t.products.find}
          </Button>
          <CheckField
            checked={onlyMarked}
            onChange={(e) => setOnlyMarked(e.target.checked)}
            label={t.products.onlyMarked}
          />
        </form>
        {list.isPending && <p className="text-text-muted">{t.common.loading}</p>}
        {list.isError && <Alert>{t.products.loadFailed}</Alert>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {change.data && !change.data.ok && <Alert>{describe(change.data.error)}</Alert>}
        {change.data?.ok && <Notice>{t.products.saved}</Notice>}
        {list.data && !failed && products.length === 0 && (
          <p className="text-text-muted">
            {q || onlyMarked ? t.products.noMatch : t.products.none}
          </p>
        )}
        {products.length > 0 && (
          <ProductList
            products={products}
            locale={locale}
            busy={!hydrated || change.isPending}
            texts={{
              marked: t.products.marked,
              inactive: t.products.inactive,
              noPicture: t.products.noPicture,
              mark: t.products.mark,
              clear: t.products.clear,
              reason: t.products.reason,
              confirm: t.products.confirm,
              cancel: t.products.cancel,
            }}
            onChange={async (productId, required, reason) =>
              (await change.mutateAsync({ productId, required, reason })).ok
            }
            pictureAction={({ id, name, imageFileId }) =>
              imageFileId && (
                <PictureRemoval
                  key={imageFileId}
                  label={t.storePictures.remove(t.products.pictureOf(name))}
                  remove={(reason) =>
                    removeFn({
                      data: { storeId, productId: id, fileId: imageFileId, reason },
                    })
                  }
                  onRemoved={() => void queryClient.invalidateQueries({ queryKey: key })}
                />
              )
            }
          />
        )}
        <div className="flex gap-2">
          {list.hasNextPage && (
            <Button
              type="button"
              variant="ghost"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              {t.products.more}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.coverage.close}
          </Button>
        </div>
      </div>
    </Card>
  );
}
