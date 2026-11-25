import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  describeFailure,
  Notice,
  SelectField,
  TextField,
} from '../../components/ui';
import { catalogKey, stockKey, type StoreView, useBranch } from '../../lib/branch';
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
  return result && !result.ok ? <Alert>{describeFailure(result.error)}</Alert> : null;
}

function CatalogPage() {
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const catalogFn = useServerFn(getCatalog);
  const catalog = useQuery({
    queryKey: catalogKey(storeId),
    queryFn: () => catalogFn({ data: { storeId } }),
  });

  if (!store.data?.ok) return null;
  if (catalog.isPending) return <p className="text-sm text-slate-500">Loading the menu…</p>;
  if (catalog.isError) return <Alert>Could not load the menu. Try again.</Alert>;
  if (!catalog.data.ok) return <Alert>{describeFailure(catalog.data.error)}</Alert>;
  const categories = catalog.data.value;
  const currency = store.data.value.currency;
  const manage = can('catalog.manage');
  const availability = can('inventory.availability');

  return (
    <div className="space-y-6">
      {manage && <NewCategory storeId={storeId} />}
      {categories.length === 0 && (
        <p className="text-sm text-slate-500">
          No categories yet{manage ? ': add one above.' : '.'}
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
  const fn = useServerFn(createCategory);
  const hydrated = useHydrated();
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const create = useCatalogMutation(storeId, () =>
    fn({ data: { storeId, name, ...(nameAr.trim() ? { nameAr } : {}) } }),
  );
  return (
    <Card title="New category">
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
        <TextField label="Category name" value={name} onChange={(e) => setName(e.target.value)} />
        <TextField
          label="Arabic category name"
          dir="rtl"
          value={nameAr}
          onChange={(e) => setNameAr(e.target.value)}
        />
        <Button type="submit" disabled={!hydrated || create.isPending || !name.trim()}>
          Add category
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
        <h2 className="text-lg font-semibold">{category.name}</h2>
        {category.nameAr && (
          <span dir="rtl" className="text-slate-500">
            {category.nameAr}
          </span>
        )}
        {!category.isActive && <Badge tone="slate">Hidden from customers</Badge>}
        {manage && (
          <Button
            variant="ghost"
            className="ml-auto"
            disabled={!hydrated || toggle.isPending}
            onClick={() => toggle.mutate(undefined)}
          >
            {category.isActive ? 'Hide category' : 'Show category'}
          </Button>
        )}
      </div>
      <Failure result={toggle.data} />
      {category.products.length === 0 ? (
        <p className="text-sm text-slate-500">No products in this category.</p>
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
  const busy = !hydrated || setAvailable.isPending;

  return (
    <li className="space-y-2 py-4 text-sm" data-testid={`product-${product.name}`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{product.name}</span>
        {product.variants.length === 0 && (
          <span data-testid="product-price">{formatMoney(product.priceMinor, currency)}</span>
        )}
        <Badge tone={product.isAvailable ? 'green' : 'red'}>
          <span data-testid="product-availability">
            {product.isAvailable ? 'Available' : 'Sold out'}
          </span>
        </Badge>
        {!product.isActive && <Badge tone="slate">Inactive</Badge>}
        <div className="ml-auto flex gap-2">
          {availability && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setAvailable.mutate({ available: !product.isAvailable })}
            >
              {product.isAvailable ? 'Mark sold out' : 'Mark available'}
            </Button>
          )}
          {manage && product.variants.length === 0 && (
            <Button variant="ghost" onClick={() => setEditing(!editing)}>
              Edit price
            </Button>
          )}
          {manage && (
            <Button
              variant="ghost"
              disabled={!hydrated || remove.isPending}
              onClick={() => {
                if (window.confirm(`Remove ${product.name}? Past orders keep their copy.`)) {
                  remove.mutate(undefined);
                }
              }}
            >
              Remove
            </Button>
          )}
        </div>
      </div>
      {product.description && <p className="text-slate-500">{product.description}</p>}
      {editing && (
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            savePrice.mutate(undefined, { onSuccess: (r) => r.ok && setEditing(false) });
          }}
        >
          <TextField
            label={`New price (${currency.code})`}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            errors={priceMinor === null ? [`Use at most ${currency.exponent} decimals`] : []}
          />
          <Button type="submit" disabled={!hydrated || priceMinor === null || savePrice.isPending}>
            Save price
          </Button>
        </form>
      )}
      {product.variants.length > 0 && (
        <ul className="ml-4 space-y-1">
          {product.variants.map((v) => (
            <li key={v.id} className="flex items-center gap-3" data-testid={`variant-${v.name}`}>
              <span>{v.name}</span>
              <span>{formatMoney(v.priceMinor, currency)}</span>
              {!v.isAvailable && <Badge tone="red">Sold out</Badge>}
              {availability && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    setAvailable.mutate({ available: !v.isAvailable, variantId: v.id })
                  }
                >
                  {v.isAvailable ? 'Sold out' : 'Available'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {product.optionGroups.map((g) => (
        <div key={g.id} className="ml-4">
          <p className="text-slate-600">
            {g.name}{' '}
            <span className="text-xs text-slate-400">
              (choose {g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`})
            </span>
          </p>
          <ul className="ml-4 space-y-1">
            {g.options.map((o) => (
              <li key={o.id} className="flex items-center gap-3">
                <span>{o.name}</span>
                <span>+{formatMoney(o.priceMinor, currency)}</span>
                {!o.isAvailable && <Badge tone="red">Sold out</Badge>}
                {availability && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      setAvailable.mutate({ available: !o.isAvailable, optionId: o.id })
                    }
                  >
                    {o.isAvailable ? 'Sold out' : 'Available'}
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
    </li>
  );
}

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

function NewProduct({
  storeId,
  categories,
  currency,
}: {
  storeId: string;
  categories: Category[];
  currency: Currency;
}) {
  const fn = useServerFn(createProduct);
  const hydrated = useHydrated();
  const exp = currency.exponent;
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '');
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [variants, setVariants] = useState<PricedLine[]>([]);
  const [groups, setGroups] = useState<GroupDraft[]>([]);

  const variantLines = toMinorLines(variants, exp);
  const basePrice = parseMajor(price, exp);
  const groupLines = groups.map((g) => ({
    name: g.name.trim(),
    minSelect: Number(g.minSelect),
    maxSelect: Number(g.maxSelect),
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
    setVariants([]);
    setGroups([]);
  };

  return (
    <Card title="New product">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(undefined, { onSuccess: (r) => r.ok && reset() });
        }}
      >
        <div className="grid grid-cols-2 gap-4">
          <SelectField
            label="Category"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
          <TextField label="Product name" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            label="Arabic product name"
            dir="rtl"
            value={nameAr}
            onChange={(e) => setNameAr(e.target.value)}
          />
          <TextField
            label={`Price (${currency.code})`}
            inputMode="decimal"
            value={price}
            hint={
              variants.length > 0 ? 'With variants, each variant has its own price.' : undefined
            }
            onChange={(e) => setPrice(e.target.value)}
            errors={price !== '' && basePrice === null ? [`Use at most ${exp} decimals`] : []}
          />
          <div className="col-span-2">
            <TextField
              label="Description"
              value={description}
              maxLength={1000}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700">
            Sizes or variants (optional)
          </legend>
          {variants.map((v, i) => (
            <div key={i} className="flex items-end gap-3">
              <TextField
                label={`Variant ${i + 1} name`}
                value={v.name}
                onChange={(e) =>
                  setVariants(
                    variants.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                  )
                }
              />
              <TextField
                label={`Variant ${i + 1} price (${currency.code})`}
                inputMode="decimal"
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
                Remove
              </Button>
            </div>
          ))}
          <Button
            variant="ghost"
            onClick={() => setVariants([...variants, { name: '', price: '' }])}
          >
            Add variant
          </Button>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-700">
            Choices and extras (optional)
          </legend>
          {groups.map((g, gi) => {
            const setGroup = (patch: Partial<GroupDraft>) =>
              setGroups(groups.map((x, j) => (j === gi ? { ...x, ...patch } : x)));
            return (
              <div key={gi} className="space-y-2 rounded-md border border-slate-200 p-3">
                <div className="flex items-end gap-3">
                  <TextField
                    label={`Group ${gi + 1} name`}
                    value={g.name}
                    onChange={(e) => setGroup({ name: e.target.value })}
                  />
                  <TextField
                    label="Choose at least"
                    inputMode="numeric"
                    value={g.minSelect}
                    onChange={(e) => setGroup({ minSelect: e.target.value })}
                  />
                  <TextField
                    label="Choose at most"
                    inputMode="numeric"
                    value={g.maxSelect}
                    onChange={(e) => setGroup({ maxSelect: e.target.value })}
                  />
                  <Button
                    variant="ghost"
                    onClick={() => setGroups(groups.filter((_, j) => j !== gi))}
                  >
                    Remove group
                  </Button>
                </div>
                {g.options.map((o, oi) => (
                  <div key={oi} className="ml-4 flex items-end gap-3">
                    <TextField
                      label={`Choice ${oi + 1}`}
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
                      label={`Extra price (${currency.code})`}
                      inputMode="decimal"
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
                  Add choice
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
            Add choice group
          </Button>
        </fieldset>

        <Failure result={create.data} />
        {create.data?.ok && <Notice>Product added.</Notice>}
        <Button type="submit" disabled={!hydrated || !valid || create.isPending}>
          Add product
        </Button>
      </form>
    </Card>
  );
}
