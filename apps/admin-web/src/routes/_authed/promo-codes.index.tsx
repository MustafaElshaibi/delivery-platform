import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  LimitsMissing,
  type Market,
  selectClass,
  STATUSES,
  useLimits,
  useMarkets,
  useTerms,
} from '../../components/promotions';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { type CodeForm, codeBody, emptyCodeForm } from '../../lib/promotions';
import { storeTypeName } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import { createPromoCode, listPromoCodes } from '../../server/promotions.functions';
import { listStoreTypes } from '../../server/store-types.functions';

/** Platform promo codes (ADR-0048, T-PROMO-001): list, filter and draft. */
export const Route = createFileRoute('/_authed/promo-codes/')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'promotions.read')) throw redirect({ to: '/' });
  },
  component: PromoCodesPage,
});

type Status = (typeof STATUSES)[number];

function PromoCodesPage() {
  const t = useT();
  const describe = useDescribeError();
  const { profile } = Route.useRouteContext();
  const markets = useMarkets(profile);
  const listFn = useServerFn(listPromoCodes);
  const [marketId, setMarketId] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const terms = useTerms();
  const codes = useInfiniteQuery({
    queryKey: ['admin-promo-codes', marketId, status],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await listFn({
        data: {
          ...(marketId ? { marketId } : {}),
          ...(status ? { status } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      });
      if (!r.ok) throw new Error(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const items = codes.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.promotions.codesTitle}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.promotions.codesIntro}</p>
      <div className="flex flex-wrap gap-4">
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t.promotions.market}</span>
          <select
            className={selectClass}
            value={marketId}
            onChange={(e) => setMarketId(e.target.value)}
          >
            <option value="">{t.promotions.allMarkets}</option>
            {markets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t.promotions.statusFilter}</span>
          <select
            className={selectClass}
            value={status}
            onChange={(e) => setStatus(e.target.value as Status | '')}
          >
            <option value="">{t.promotions.anyStatus}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t.promotions.status[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Card>
        {codes.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {codes.isError && <Alert>{codes.error.message || t.promotions.failed}</Alert>}
        {codes.data && items.length === 0 && (
          <p className="text-sm text-slate-500">{t.promotions.none}</p>
        )}
        <ul className="divide-y divide-slate-100" data-testid="promo-codes">
          {items.map((c) => {
            const market = markets.find((m) => m.id === c.marketId);
            const words = terms(c, market);
            return (
              <li key={c.id} className="space-y-1 py-3 text-sm" data-testid={`code-${c.code}`}>
                <div className="flex flex-wrap items-center gap-3">
                  <Link
                    to="/promo-codes/$codeId"
                    params={{ codeId: c.id }}
                    className="font-mono font-semibold underline"
                  >
                    <bdi dir="ltr">{c.code}</bdi>
                  </Link>
                  <bdi>{c.name}</bdi>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs" data-testid="status">
                    {t.promotions.status[c.status] ?? c.status}
                  </span>
                </div>
                <p>
                  <bdi>{words.discount}</bdi> · <bdi>{words.period}</bdi>
                  {market && <span className="text-slate-500"> ({market.timeZone})</span>}
                </p>
                <p className="text-slate-600">
                  {t.promotions.spent}: <bdi>{words.money(c.spentMinor)}</bdi> ·{' '}
                  {t.promotions.reserved}: <bdi>{words.money(c.reservedMinor)}</bdi> ·{' '}
                  {t.promotions.budget}: <bdi>{words.money(c.budgetMinor ?? '0')}</bdi>
                </p>
              </li>
            );
          })}
        </ul>
        {codes.hasNextPage && (
          <Button
            variant="ghost"
            disabled={codes.isFetchingNextPage}
            onClick={() => void codes.fetchNextPage()}
          >
            {t.promotions.loadMore}
          </Button>
        )}
      </Card>
      {hasPermission(profile, 'promotions.manage') && <NewCode markets={markets} />}
    </div>
  );
}

function NewCode({ markets }: { markets: Market[] }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const createFn = useServerFn(createPromoCode);
  const typesFn = useServerFn(listStoreTypes);
  const [marketId, setMarketId] = useState('');
  const [form, setForm] = useState<CodeForm>(emptyCodeForm);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const market = markets.find((m) => m.id === marketId);
  const limits = useLimits(market?.id);
  const types = useQuery({ queryKey: ['admin-store-types'], queryFn: () => typesFn() });
  const set = <K extends keyof CodeForm>(key: K, value: CodeForm[K]) =>
    setForm((old) => ({ ...old, [key]: value }));
  const create = useMutation({
    mutationFn: (data: Parameters<typeof createFn>[0]['data']) => createFn({ data }),
    onSuccess: async (result) => {
      if (result.ok) {
        setForm(emptyCodeForm);
        await queryClient.invalidateQueries({ queryKey: ['admin-promo-codes'] });
        return;
      }
      setProblems(
        Object.fromEntries(
          (result.error.details ?? [])
            .filter((d) => d.field)
            .map((d) => [d.field!, t.promotions.field.invalid]),
        ),
      );
    },
  });
  const limitsMissing =
    market && limits && !(limits.value?.maxCodeBudget && limits.value.ownApprovalMaxBudget);

  const input = (field: string, key: keyof CodeForm, label: string, type = 'text') => (
    <TextField
      label={label}
      type={type}
      dir={key === 'name' ? 'auto' : 'ltr'}
      value={form[key] as string}
      onChange={(e) => set(key, e.target.value)}
      errors={problems[field] ? [problems[field]] : []}
    />
  );
  const currency = market?.currency ?? '';

  return (
    <div data-testid="new-code">
      <Card title={t.promotions.create.title}>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!market) return setProblems({ marketId: t.promotions.field.required });
            const made = codeBody(
              form,
              { marketId: market.id, exponent: market.exponent, timeZone: market.timeZone },
              new Date(),
            );
            if (!made.ok) {
              setProblems(
                Object.fromEntries(
                  Object.entries(made.problems).map(([f, p]) => [f, t.promotions.field[p]]),
                ),
              );
              return;
            }
            setProblems({});
            create.mutate(made.body);
          }}
        >
          <p className="text-sm text-slate-600">{t.promotions.create.intro}</p>
          <label className="block max-w-sm text-sm">
            <span className="mb-1 block font-medium">{t.promotions.market}</span>
            <select
              className={selectClass}
              value={marketId}
              onChange={(e) => setMarketId(e.target.value)}
            >
              <option value="">{t.promotions.choose}</option>
              {markets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            {problems.marketId && (
              <span className="mt-1 block text-xs text-red-600">{problems.marketId}</span>
            )}
          </label>
          {limitsMissing && (
            <LimitsMissing marketId={market.id} text={t.promotions.limitsMissing} />
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {input('code', 'code', t.promotions.create.code)}
            {input('name', 'name', t.promotions.create.name)}
            <TextField
              label={t.promotions.create.nameAr}
              dir="rtl"
              maxLength={80}
              value={form.nameAr}
              onChange={(e) => set('nameAr', e.target.value)}
            />
            <label className="block text-sm">
              <span className="mb-1 block font-medium">{t.promotions.create.type}</span>
              <select
                className={selectClass}
                value={form.discountType}
                onChange={(e) => set('discountType', e.target.value as CodeForm['discountType'])}
              >
                <option value="PERCENTAGE">{t.promotions.create.percentage}</option>
                <option value="FIXED">{t.promotions.create.fixed}</option>
              </select>
            </label>
            {form.discountType === 'PERCENTAGE' ? (
              <>
                {input('rateBps', 'percent', t.promotions.create.percent)}
                {input(
                  'maxDiscountMinor',
                  'maxDiscount',
                  t.promotions.create.maxDiscount(currency),
                )}
              </>
            ) : (
              input('amountMinor', 'amount', t.promotions.create.amount(currency))
            )}
            {input('minItemsMinor', 'minItems', t.promotions.create.minItems(currency))}
            {input('startsAt', 'startsAt', t.promotions.create.startsAt, 'datetime-local')}
            {input('endsAt', 'endsAt', t.promotions.create.endsAt, 'datetime-local')}
            {input('budgetMinor', 'budget', t.promotions.create.budget(currency))}
            {input('perCustomerLimit', 'perCustomer', t.promotions.create.perCustomer)}
          </div>
          {market && (
            <p className="text-xs text-slate-500">{t.promotions.timesIn(market.timeZone)}</p>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.firstOrderOnly}
              onChange={(e) => set('firstOrderOnly', e.target.checked)}
            />
            {t.promotions.create.firstOrder}
          </label>
          {types.data?.ok && (
            <fieldset className="text-sm">
              <legend className="font-medium">{t.promotions.create.storeTypes}</legend>
              <div className="flex flex-wrap gap-4">
                {types.data.types.map((type) => (
                  <label key={type.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.storeTypes.includes(type.code)}
                      onChange={(e) =>
                        set(
                          'storeTypes',
                          e.target.checked
                            ? [...form.storeTypes, type.code]
                            : form.storeTypes.filter((c) => c !== type.code),
                        )
                      }
                    />
                    <bdi>{storeTypeName(type, locale)}</bdi>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
          {create.data?.ok && (
            <p role="status" className="text-sm text-green-700">
              {t.promotions.create.saved}
            </p>
          )}
          <Button type="submit" disabled={!hydrated || create.isPending}>
            {t.promotions.create.submit}
          </Button>
        </form>
      </Card>
    </div>
  );
}
