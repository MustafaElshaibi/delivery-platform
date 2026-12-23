import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { PrescriptionField } from '../../components/prescription-field';
import { Alert, Badge, Button, Card, Notice, SelectField, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { catalogKey, stockKey, type StoreView, useBranch } from '../../lib/branch';
import { toAsciiDigits } from '../../lib/digits';
import { formatMoney, minorToInput, parseMajor } from '../../lib/money';
import { PICTURE_TYPES, type PictureType, pictureProblem, putPicture } from '../../lib/picture';
import { useHydrated } from '../../lib/use-hydrated';
import type { Result } from '../../server/call';
import {
  createCategory,
  createProduct,
  deleteProduct,
  getCatalog,
  setAvailability,
  updateCategory,
  updateProduct,
} from '../../server/catalog.functions';
import { completeUpload, startPictureUpload } from '../../server/files.functions';

export const Route = createFileRoute('/_authed/stores/$storeId/catalog')({
  component: CatalogPage,
});

type Category = components['schemas']['CategoryDto'];
type Product = components['schemas']['ProductDto'];
type Currency = StoreView['currency'];

/** Every catalog change reloads the catalog (and stock, whose rows follow products). */
function useCatalogMutation<I, T>(storeId: string, fn: (input: I) => Promise<Result<T>>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (r) => {
      if (r.ok) {
        await queryClient.invalidateQueries({ queryKey: catalogKey(storeId) });
        await queryClient.invalidateQueries({ queryKey: stockKey(storeId) });
      }
    },
  });
}

function Failure({ result }: { result: Result<unknown> | undefined }) {
  const describe = useDescribeError();
  return result && !result.ok ? <Alert>{describe(result.error)}</Alert> : null;
}

function CatalogPage() {
  const t = useT();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const catalogFn = useServerFn(getCatalog);
  const catalog = useQuery({
    queryKey: catalogKey(storeId),
    queryFn: () => catalogFn({ data: { storeId } }),
  });

  if (!store.data?.ok) return null;
  if (catalog.isPending) return <p className="text-sm text-slate-500">{t.catalog.loading}</p>;
  if (catalog.isError) return <Alert>{t.catalog.loadFailed}</Alert>;
  if (!catalog.data.ok) return <Alert>{describe(catalog.data.error)}</Alert>;
  const categories = catalog.data.value;
  const currency = store.data.value.currency;
  const manage = can('catalog.manage');
  const availability = can('inventory.availability');

  return (
    <div className="space-y-6">
      {manage && <NewCategory storeId={storeId} />}
      {categories.length === 0 && (
        <p className="text-sm text-slate-500">
          {manage ? t.catalog.noCategoriesAddAbove : t.catalog.noCategories}
        </p>
      )}
      {categories.map((c) => (
        <CategoryCard
          key={c.id}
          storeId={storeId}
          category={c}
          currency={currency}
          manage={manage}
          availability={availability}
        />
      ))}
      {manage && categories.length > 0 && (
        <NewProduct storeId={storeId} categories={categories} currency={currency} />
      )}
    </div>
  );
}

function NewCategory({ storeId }: { storeId: string }) {
  const t = useT();
  const fn = useServerFn(createCategory);
  const hydrated = useHydrated();
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const create = useCatalogMutation(storeId, () =>
    fn({ data: { storeId, name, ...(nameAr.trim() ? { nameAr } : {}) } }),
  );
  return (
    <Card title={t.catalog.newCategory}>
      <form
        className="flex items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(undefined, {
            onSuccess: (r) => {
              if (r.ok) {
                setName('');
                setNameAr('');
              }
            },
          });
        }}
      >
        <TextField
          label={t.catalog.categoryName}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label={t.catalog.arabicCategoryName}
          dir="rtl"
          value={nameAr}
          onChange={(e) => setNameAr(e.target.value)}
        />
        <Button type="submit" disabled={!hydrated || create.isPending || !name.trim()}>
          {t.catalog.addCategory}
        </Button>
      </form>
      <div className="mt-3">
        <Failure result={create.data} />
      </div>
    </Card>
  );
}

function CategoryCard({
  storeId,
  category,
  currency,
  manage,
  availability,
}: {
  storeId: string;
  category: Category;
  currency: Currency;
  manage: boolean;
  availability: boolean;
}) {
  const t = useT();
  const fn = useServerFn(updateCategory);
  const hydrated = useHydrated();
  const toggle = useCatalogMutation(storeId, () =>
    fn({ data: { storeId, categoryId: category.id, isActive: !category.isActive } }),
  );
  return (
    <section
      className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      data-testid={`category-${category.name}`}
    >
      <div className="mb-4 flex items-center gap-3">
        <h2 className="text-lg font-semibold">
          <bdi>{category.name}</bdi>
        </h2>
        {category.nameAr && (
          <bdi dir="rtl" className="text-slate-500">
            {category.nameAr}
          </bdi>
        )}
        {!category.isActive && <Badge tone="slate">{t.catalog.hiddenFromCustomers}</Badge>}
        {manage && (
          <Button
            variant="ghost"
            className="ms-auto"
            disabled={!hydrated || toggle.isPending}
            onClick={() => toggle.mutate(undefined)}
          >
            {category.isActive ? t.catalog.hideCategory : t.catalog.showCategory}
          </Button>
        )}
      </div>
      <Failure result={toggle.data} />
      {category.products.length === 0 ? (
        <p className="text-sm text-slate-500">{t.catalog.noProducts}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {category.products.map((p) => (
            <ProductRow
              key={p.id}
              storeId={storeId}
              product={p}
              currency={currency}
              manage={manage}
              availability={availability}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ProductRow({
  storeId,
  product,
  currency,
  manage,
  availability,
}: {
  storeId: string;
  product: Product;
  currency: Currency;
  manage: boolean;
  availability: boolean;
}) {
  const t = useT();
  const availabilityFn = useServerFn(setAvailability);
  const updateFn = useServerFn(updateProduct);
  const deleteFn = useServerFn(deleteProduct);
  const hydrated = useHydrated();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(minorToInput(product.priceMinor, currency.exponent));
  const priceMinor = parseMajor(price, currency.exponent);

  const setAvailable = useCatalogMutation(
    storeId,
    (input: { available: boolean; variantId?: string; optionId?: string }) =>
      availabilityFn({ data: { storeId, productId: product.id, ...input } }),
  );
  const savePrice = useCatalogMutation(storeId, () =>
    updateFn({ data: { storeId, productId: product.id, priceMinor: priceMinor ?? '' } }),
  );
  const remove = useCatalogMutation(storeId, () =>
    deleteFn({ data: { storeId, productId: product.id } }),
  );
  const markPrescription = useCatalogMutation(storeId, () =>
    updateFn({ data: { storeId, productId: product.id, requiresPrescription: true } }),
  );
  const busy = !hydrated || setAvailable.isPending;

  return (
    <li className="space-y-2 py-4 text-sm" data-testid={`product-${product.name}`}>
      <div className="flex flex-wrap items-center gap-3">
        <ProductPicture storeId={storeId} product={product} manage={manage} />
        <bdi className="font-medium">{product.name}</bdi>
        {product.variants.length === 0 && (
          <bdi data-testid="product-price">{formatMoney(product.priceMinor, currency)}</bdi>
        )}
        <Badge tone={product.isAvailable ? 'green' : 'red'}>
          <span data-testid="product-availability" data-available={String(product.isAvailable)}>
            {product.isAvailable ? t.catalog.available : t.catalog.soldOut}
          </span>
        </Badge>
        {!product.isActive && <Badge tone="slate">{t.catalog.inactive}</Badge>}
        <div className="ms-auto flex gap-2">
          {availability && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setAvailable.mutate({ available: !product.isAvailable })}
            >
              {product.isAvailable ? t.catalog.markSoldOut : t.catalog.markAvailable}
            </Button>
          )}
          {manage && product.variants.length === 0 && (
            <Button variant="ghost" onClick={() => setEditing(!editing)}>
              {t.catalog.editPrice}
            </Button>
          )}
          {manage && (
            <Button
              variant="ghost"
              disabled={!hydrated || remove.isPending}
              onClick={() => {
                if (window.confirm(t.catalog.confirmRemove(product.name))) {
                  remove.mutate(undefined);
                }
              }}
            >
              {t.common.remove}
            </Button>
          )}
        </div>
      </div>
      {product.description && <p className="text-slate-500">{product.description}</p>}
      {(manage || product.requiresPrescription) && (
        <PrescriptionField
          name={product.name}
          saved={product.requiresPrescription}
          checked={markPrescription.isPending}
          disabled={!hydrated || markPrescription.isPending}
          texts={prescriptionTexts(t)}
          onChange={() => {
            if (window.confirm(t.catalog.confirmPrescription(product.name))) {
              markPrescription.mutate(undefined);
            }
          }}
        />
      )}
      {editing && (
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            savePrice.mutate(undefined, { onSuccess: (r) => r.ok && setEditing(false) });
          }}
        >
          <TextField
            label={t.catalog.newPrice(currency.code)}
            inputMode="decimal"
            dir="ltr"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            errors={priceMinor === null ? [t.catalog.maxDecimals(currency.exponent)] : []}
          />
          <Button type="submit" disabled={!hydrated || priceMinor === null || savePrice.isPending}>
            {t.catalog.savePrice}
          </Button>
        </form>
      )}
      {product.variants.length > 0 && (
        <ul className="ms-4 space-y-1">
          {product.variants.map((v) => (
            <li key={v.id} className="flex items-center gap-3" data-testid={`variant-${v.name}`}>
              <bdi>{v.name}</bdi>
              <bdi>{formatMoney(v.priceMinor, currency)}</bdi>
              {!v.isAvailable && <Badge tone="red">{t.catalog.soldOut}</Badge>}
              {availability && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    setAvailable.mutate({ available: !v.isAvailable, variantId: v.id })
                  }
                >
                  {v.isAvailable ? t.catalog.soldOut : t.catalog.available}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {product.optionGroups.map((g) => (
        <div key={g.id} className="ms-4">
          <p className="text-slate-600">
            <bdi>{g.name}</bdi>{' '}
            <span className="text-xs text-slate-400">
              {t.catalog.choose(
                g.minSelect === g.maxSelect ? String(g.minSelect) : `${g.minSelect}–${g.maxSelect}`,
              )}
            </span>
          </p>
          <ul className="ms-4 space-y-1">
            {g.options.map((o) => (
              <li key={o.id} className="flex items-center gap-3">
                <bdi>{o.name}</bdi>
                <bdi>+{formatMoney(o.priceMinor, currency)}</bdi>
                {!o.isAvailable && <Badge tone="red">{t.catalog.soldOut}</Badge>}
                {availability && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      setAvailable.mutate({ available: !o.isAvailable, optionId: o.id })
                    }
                  >
                    {o.isAvailable ? t.catalog.soldOut : t.catalog.available}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <Failure result={setAvailable.data} />
      <Failure result={savePrice.data} />
      <Failure result={remove.data} />
      <Failure result={markPrescription.data} />
    </li>
  );
}

const prescriptionTexts = (t: ReturnType<typeof useT>) => ({
  label: t.catalog.needsPrescription,
  hint: t.catalog.prescriptionHint,
  locked: t.catalog.prescriptionLocked,
});

interface PricedLine {
  name: string;
  price: string;
}
interface GroupDraft {
  name: string;
  minSelect: string;
  maxSelect: string;
  options: PricedLine[];
}

/** Lines whose price is valid for this currency, or null when any line is invalid. */
function toMinorLines(lines: PricedLine[], exponent: number) {
  const out: { name: string; priceMinor: string }[] = [];
  for (const l of lines) {
    if (!l.name.trim()) continue;
    const priceMinor = parseMajor(l.price.trim() === '' ? '0' : l.price, exponent);
    if (priceMinor === null) return null;
    out.push({ name: l.name.trim(), priceMinor });
  }
  return out;
}

/** A whole number typed with any digits ("٢" is 2); NaN otherwise. */
const wholeNumber = (text: string) => {
  const ascii = toAsciiDigits(text.trim());
  return /^\d{1,3}$/.test(ascii) ? Number(ascii) : NaN;
};

function NewProduct({
  storeId,
  categories,
  currency,
}: {
  storeId: string;
  categories: Category[];
  currency: Currency;
}) {
  const t = useT();
  const fn = useServerFn(createProduct);
  const hydrated = useHydrated();
  const exp = currency.exponent;
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '');
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [prescription, setPrescription] = useState(false);
  const [variants, setVariants] = useState<PricedLine[]>([]);
  const [groups, setGroups] = useState<GroupDraft[]>([]);

  const variantLines = toMinorLines(variants, exp);
  const basePrice = parseMajor(price, exp);
  const groupLines = groups.map((g) => ({
    name: g.name.trim(),
    minSelect: wholeNumber(g.minSelect),
    maxSelect: wholeNumber(g.maxSelect),
    options: toMinorLines(g.options, exp),
  }));
  const groupsValid = groupLines.every(
    (g) =>
      g.name &&
      g.options &&
      g.options.length > 0 &&
      Number.isInteger(g.minSelect) &&
      Number.isInteger(g.maxSelect),
  );
  const valid =
    name.trim() !== '' &&
    categoryId !== '' &&
    variantLines !== null &&
    basePrice !== null &&
    groupsValid;

  const create = useCatalogMutation(storeId, () =>
    fn({
      data: {
        storeId,
        categoryId,
        name,
        ...(nameAr.trim() ? { nameAr } : {}),
        ...(description.trim() ? { description } : {}),
        priceMinor: basePrice ?? '',
        ...(prescription ? { requiresPrescription: true } : {}),
        variants: variantLines ?? [],
        optionGroups: groupLines.map((g) => ({ ...g, options: g.options ?? [] })),
      },
    }),
  );

  const reset = () => {
    setName('');
    setNameAr('');
    setDescription('');
    setPrice('');
    setPrescription(false);
    setVariants([]);
    setGroups([]);
  };

  return (
    <Card title={t.catalog.newProduct}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(undefined, { onSuccess: (r) => r.ok && reset() });
        }}
      >
        <div className="grid grid-cols-2 gap-4">
          <SelectField
            label={t.catalog.category}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
          <TextField
            label={t.catalog.productName}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <TextField
            label={t.catalog.arabicProductName}
            dir="rtl"
            value={nameAr}
            onChange={(e) => setNameAr(e.target.value)}
          />
          <TextField
            label={t.catalog.price(currency.code)}
            inputMode="decimal"
            dir="ltr"
            value={price}
            hint={variants.length > 0 ? t.catalog.variantsOwnPrice : undefined}
            onChange={(e) => setPrice(e.target.value)}
            errors={price !== '' && basePrice === null ? [t.catalog.maxDecimals(exp)] : []}
          />
          <div className="col-span-2">
            <TextField
              label={t.catalog.description}
              value={description}
              maxLength={1000}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>

        <PrescriptionField
          saved={false}
          checked={prescription}
          texts={prescriptionTexts(t)}
          onChange={setPrescription}
        />

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700">{t.catalog.variants}</legend>
          {variants.map((v, i) => (
            <div key={i} className="flex items-end gap-3">
              <TextField
                label={t.catalog.variantName(i + 1)}
                value={v.name}
                onChange={(e) =>
                  setVariants(
                    variants.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                  )
                }
              />
              <TextField
                label={t.catalog.variantPrice(i + 1, currency.code)}
                inputMode="decimal"
                dir="ltr"
                value={v.price}
                onChange={(e) =>
                  setVariants(
                    variants.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)),
                  )
                }
              />
              <Button
                variant="ghost"
                onClick={() => setVariants(variants.filter((_, j) => j !== i))}
              >
                {t.common.remove}
              </Button>
            </div>
          ))}
          <Button
            variant="ghost"
            onClick={() => setVariants([...variants, { name: '', price: '' }])}
          >
            {t.catalog.addVariant}
          </Button>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-700">{t.catalog.choices}</legend>
          {groups.map((g, gi) => {
            const setGroup = (patch: Partial<GroupDraft>) =>
              setGroups(groups.map((x, j) => (j === gi ? { ...x, ...patch } : x)));
            return (
              <div key={gi} className="space-y-2 rounded-md border border-slate-200 p-3">
                <div className="flex items-end gap-3">
                  <TextField
                    label={t.catalog.groupName(gi + 1)}
                    value={g.name}
                    onChange={(e) => setGroup({ name: e.target.value })}
                  />
                  <TextField
                    label={t.catalog.chooseAtLeast}
                    inputMode="numeric"
                    dir="ltr"
                    value={g.minSelect}
                    onChange={(e) => setGroup({ minSelect: e.target.value })}
                  />
                  <TextField
                    label={t.catalog.chooseAtMost}
                    inputMode="numeric"
                    dir="ltr"
                    value={g.maxSelect}
                    onChange={(e) => setGroup({ maxSelect: e.target.value })}
                  />
                  <Button
                    variant="ghost"
                    onClick={() => setGroups(groups.filter((_, j) => j !== gi))}
                  >
                    {t.catalog.removeGroup}
                  </Button>
                </div>
                {g.options.map((o, oi) => (
                  <div key={oi} className="ms-4 flex items-end gap-3">
                    <TextField
                      label={t.catalog.choice(oi + 1)}
                      value={o.name}
                      onChange={(e) =>
                        setGroup({
                          options: g.options.map((x, j) =>
                            j === oi ? { ...x, name: e.target.value } : x,
                          ),
                        })
                      }
                    />
                    <TextField
                      label={t.catalog.extraPrice(currency.code)}
                      inputMode="decimal"
                      dir="ltr"
                      value={o.price}
                      onChange={(e) =>
                        setGroup({
                          options: g.options.map((x, j) =>
                            j === oi ? { ...x, price: e.target.value } : x,
                          ),
                        })
                      }
                    />
                  </div>
                ))}
                <Button
                  variant="ghost"
                  onClick={() => setGroup({ options: [...g.options, { name: '', price: '' }] })}
                >
                  {t.catalog.addChoice}
                </Button>
              </div>
            );
          })}
          <Button
            variant="ghost"
            onClick={() =>
              setGroups([
                ...groups,
                { name: '', minSelect: '0', maxSelect: '1', options: [{ name: '', price: '' }] },
              ])
            }
          >
            {t.catalog.addChoiceGroup}
          </Button>
        </fieldset>

        <Failure result={create.data} />
        {create.data?.ok && <Notice>{t.catalog.productAdded}</Notice>}
        <Button type="submit" disabled={!hydrated || !valid || create.isPending}>
          {t.catalog.addProduct}
        </Button>
      </form>
    </Card>
  );
}

/**
 * The product's picture (T-CATALOG-003): a thumbnail, and for catalog.manage an upload and a
 * remove. The API cleans the image and checks its size; the browser checks type and size first.
 */
function ProductPicture({
  storeId,
  product,
  manage,
}: {
  storeId: string;
  product: Product;
  manage: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  // A merchant waiting for review may not publish pictures yet (T-MERCHANT-009).
  const awaitingApproval = useBranch(storeId).membership?.merchantStatus === 'PENDING_REVIEW';
  const startFn = useServerFn(startPictureUpload);
  const completeFn = useServerFn(completeUpload);
  const updateFn = useServerFn(updateProduct);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attach = useCatalogMutation(storeId, (imageFileId: string | null) =>
    updateFn({ data: { storeId, productId: product.id, imageFileId } }),
  );

  async function upload(file: File) {
    setError(null);
    const problem = pictureProblem('PRODUCT_IMAGE', file);
    if (problem === 'type') return setError(t.catalog.pictureWrongType);
    if (problem === 'size') return setError(t.catalog.pictureTooLarge);
    setBusy(true);
    try {
      const ticket = await startFn({
        data: {
          purpose: 'PRODUCT_IMAGE',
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
      );
      if (!stored) return setError(t.catalog.pictureUploadFailed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      const saved = await attach.mutateAsync(done.value.id);
      if (!saved.ok) setError(describe(saved.error));
    } catch {
      setError(t.catalog.pictureUploadFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2" data-testid="product-picture">
      {product.imageUrl ? (
        <img
          src={product.imageUrl}
          alt=""
          className="h-12 w-12 rounded object-cover"
          data-testid="product-picture-image"
        />
      ) : (
        <span className="flex h-12 w-12 items-center justify-center rounded border border-dashed border-slate-300 text-xs text-slate-400">
          {t.catalog.noPicture}
        </span>
      )}
      {manage && awaitingApproval && (
        <p className="max-w-40 text-xs text-amber-700">{t.pictures.afterApproval}</p>
      )}
      {manage && !awaitingApproval && (
        <div className="flex flex-col gap-1">
          <label className="cursor-pointer text-xs text-brand-primary underline">
            {busy ? t.catalog.pictureUploading : t.catalog.uploadPicture}
            <input
              type="file"
              className="sr-only"
              aria-label={`${t.catalog.uploadPicture}: ${product.name}`}
              accept={PICTURE_TYPES.join(',')}
              disabled={!hydrated || busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
                e.target.value = '';
              }}
            />
          </label>
          {product.imageUrl && (
            <button
              type="button"
              className="text-start text-xs text-slate-500 underline"
              disabled={!hydrated || busy || attach.isPending}
              onClick={() => attach.mutate(null)}
            >
              {t.catalog.removePicture}
            </button>
          )}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
