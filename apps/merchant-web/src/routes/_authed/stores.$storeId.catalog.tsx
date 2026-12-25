import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Icon } from '../../components/icon';
import { PicturePicker, usePictureUpload } from '../../components/picture-upload';
import { PrescriptionField } from '../../components/prescription-field';
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  Card,
  Empty,
  Loading,
  Notice,
  SelectField,
  TextField,
} from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { catalogKey, stockKey, type StoreView, useBranch } from '../../lib/branch';
import { toAsciiDigits } from '../../lib/digits';
import { formatMoney, minorToInput, parseMajor } from '../../lib/money';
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
  if (catalog.isPending) return <Loading>{t.catalog.loading}</Loading>;
  if (catalog.isError) return <Alert>{t.catalog.loadFailed}</Alert>;
  if (!catalog.data.ok) return <Alert>{describe(catalog.data.error)}</Alert>;
  const categories = catalog.data.value;
  const currency = store.data.value.currency;
  const manage = can('catalog.manage');
  const availability = can('inventory.availability');

  return (
    <div className={manage ? 'grid items-start gap-6 xl:grid-cols-[1fr_24rem]' : ''}>
      <div className="min-w-0 space-y-4">
        {manage && (
          <div className="flex justify-end">
            <Link
              to="/stores/$storeId/import"
              params={{ storeId }}
              className={buttonClass({ variant: 'ghost' })}
            >
              <Icon name="receipt" small />
              {t.catalogImport.link}
            </Link>
          </div>
        )}
        {manage && (
          <a href="#menu-forms" className={`${buttonClass({ variant: 'soft' })} w-full xl:hidden`}>
            <Icon name="plus" small />
            {t.catalog.goToForms}
          </a>
        )}
        {categories.length === 0 && (
          <Card>
            <Empty icon="pot">
              {manage ? t.catalog.noCategoriesAddFirst : t.catalog.noCategories}
            </Empty>
          </Card>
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
      </div>
      {manage && (
        <div id="menu-forms" className="scroll-mt-20 space-y-4">
          {categories.length > 0 && (
            <NewProduct storeId={storeId} categories={categories} currency={currency} />
          )}
          <NewCategory storeId={storeId} />
        </div>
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
        className="space-y-4"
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
        <Button
          variant="ghost"
          type="submit"
          disabled={!hydrated || create.isPending || !name.trim()}
        >
          {t.catalog.addCategory}
        </Button>
      </form>
      <div className="mt-3 empty:hidden">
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
    <Card data-testid={`category-${category.name}`}>
      <div className="mb-4 flex items-center gap-3">
        <h2 className="ws-title">
          <bdi>{category.name}</bdi>
        </h2>
        {category.nameAr && (
          <bdi dir="rtl" className="text-text-muted">
            {category.nameAr}
          </bdi>
        )}
        {!category.isActive && <Badge tone="slate">{t.catalog.hiddenFromCustomers}</Badge>}
        {manage && (
          <Button
            variant="ghost"
            size="sm"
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
        <p className="ws-body-sm text-text-muted">{t.catalog.noProducts}</p>
      ) : (
        <ul className="divide-y divide-border">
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
    </Card>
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
    <li
      className="ws-body-sm space-y-3 py-4 first:pt-0 last:pb-0"
      data-testid={`product-${product.name}`}
    >
      <div className="flex flex-wrap items-start gap-4">
        <ProductPicture storeId={storeId} product={product} manage={manage} />
        <div className="min-w-40 flex-1 space-y-1">
          <p className="ws-title-sm">
            <bdi>{product.name}</bdi>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {product.variants.length === 0 && (
              <bdi className="ws-num" data-testid="product-price">
                {formatMoney(product.priceMinor, currency)}
              </bdi>
            )}
            <Badge tone={product.isAvailable ? 'green' : 'red'}>
              <span data-testid="product-availability" data-available={String(product.isAvailable)}>
                {product.isAvailable ? t.catalog.available : t.catalog.soldOut}
              </span>
            </Badge>
            {!product.isActive && <Badge tone="slate">{t.catalog.inactive}</Badge>}
          </div>
          {product.description && <p className="ws-muted">{product.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2 sm:ms-auto">
          {availability && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setAvailable.mutate({ available: !product.isAvailable })}
            >
              {product.isAvailable ? t.catalog.markSoldOut : t.catalog.markAvailable}
            </Button>
          )}
          {manage && product.variants.length === 0 && (
            <Button variant="ghost" size="sm" onClick={() => setEditing(!editing)}>
              {t.catalog.editPrice}
            </Button>
          )}
          {manage && (
            <Button
              variant="ghost"
              size="sm"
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
        <ul className="divide-y divide-border rounded-control bg-surface-sunken px-4">
          {product.variants.map((v) => (
            <li
              key={v.id}
              className="flex min-h-12 items-center gap-3 py-1 [&>button]:ms-auto"
              data-testid={`variant-${v.name}`}
            >
              <bdi>{v.name}</bdi>
              <bdi>{formatMoney(v.priceMinor, currency)}</bdi>
              {!v.isAvailable && <Badge tone="red">{t.catalog.soldOut}</Badge>}
              {availability && (
                <Button
                  variant="ghost"
                  size="sm"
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
        <div key={g.id}>
          <p className="mb-1 font-medium">
            <bdi>{g.name}</bdi>{' '}
            <span className="ws-caption text-text-muted">
              {t.catalog.choose(
                g.minSelect === g.maxSelect ? String(g.minSelect) : `${g.minSelect}–${g.maxSelect}`,
              )}
            </span>
          </p>
          <ul className="divide-y divide-border rounded-control bg-surface-sunken px-4">
            {g.options.map((o) => (
              <li key={o.id} className="flex min-h-12 items-center gap-3 py-1 [&>button]:ms-auto">
                <bdi>{o.name}</bdi>
                <bdi>+{formatMoney(o.priceMinor, currency)}</bdi>
                {!o.isAvailable && <Badge tone="red">{t.catalog.soldOut}</Badge>}
                {availability && (
                  <Button
                    variant="ghost"
                    size="sm"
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
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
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
          <div className="sm:col-span-2 xl:col-span-1">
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
          <legend className="ws-field__label mb-2">{t.catalog.variants}</legend>
          {variants.map((v, i) => (
            <div key={i} className="grid grid-cols-2 items-end gap-3">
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
                size="sm"
                onClick={() => setVariants(variants.filter((_, j) => j !== i))}
              >
                {t.common.remove}
              </Button>
            </div>
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setVariants([...variants, { name: '', price: '' }])}
          >
            {t.catalog.addVariant}
          </Button>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="ws-field__label mb-2">{t.catalog.choices}</legend>
          {groups.map((g, gi) => {
            const setGroup = (patch: Partial<GroupDraft>) =>
              setGroups(groups.map((x, j) => (j === gi ? { ...x, ...patch } : x)));
            return (
              <div key={gi} className="space-y-3 rounded-control bg-surface-sunken p-3">
                <div className="grid grid-cols-2 items-end gap-3">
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
                    size="sm"
                    onClick={() => setGroups(groups.filter((_, j) => j !== gi))}
                  >
                    {t.catalog.removeGroup}
                  </Button>
                </div>
                {g.options.map((o, oi) => (
                  <div key={oi} className="grid grid-cols-2 items-end gap-3">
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
                  size="sm"
                  onClick={() => setGroup({ options: [...g.options, { name: '', price: '' }] })}
                >
                  {t.catalog.addChoice}
                </Button>
              </div>
            );
          })}
          <Button
            variant="ghost"
            size="sm"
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
        <Button type="submit" className="w-full" disabled={!hydrated || !valid || create.isPending}>
          {t.catalog.addProduct}
        </Button>
      </form>
    </Card>
  );
}

/**
 * The product's picture (T-CATALOG-003): a thumbnail, and for catalog.manage an upload and a
 * remove.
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
  const hydrated = useHydrated();
  const updateFn = useServerFn(updateProduct);
  const attach = useCatalogMutation(storeId, (imageFileId: string | null) =>
    updateFn({ data: { storeId, productId: product.id, imageFileId } }),
  );
  const { busy, progress, preview, error, upload } = usePictureUpload(
    'PRODUCT_IMAGE',
    t.catalog.pictureTooLarge,
    attach.mutateAsync,
  );
  // A merchant waiting for review may not publish pictures yet (T-MERCHANT-009).
  const awaitingApproval = useBranch(storeId).membership?.merchantStatus === 'PENDING_REVIEW';
  const shown = preview ?? product.imageUrl;

  return (
    <div className="w-24 space-y-1 text-center" data-testid="product-picture">
      {shown ? (
        <img
          src={shown}
          alt=""
          className="mx-auto size-20 rounded-control object-cover"
          data-testid="product-picture-image"
        />
      ) : (
        <span
          className="ws-tile mx-auto size-20 rounded-control text-deep dark:text-on-accent"
          title={t.catalog.noPicture}
        >
          <Icon name="pot" />
          <span className="sr-only">{t.catalog.noPicture}</span>
        </span>
      )}
      {manage && awaitingApproval && (
        <p className="ws-caption ws-muted">{t.pictures.afterApproval}</p>
      )}
      {manage && !awaitingApproval && (
        <div className="grid justify-items-center gap-1">
          <PicturePicker
            label={t.catalog.uploadPicture}
            name={product.name}
            className="link ws-caption"
            progress={progress}
            disabled={attach.isPending}
            onPick={upload}
          />
          {product.imageUrl && (
            <button
              type="button"
              className="ws-caption ws-muted underline underline-offset-4"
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
