import type { components } from '@dp/api-client';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Notice, SelectField, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { catalogKey, type StoreView, useBranch } from '../../lib/branch';
import { formatMinor, formatMoney } from '../../lib/money';
import {
  emptyOfferForm,
  limitIn,
  offerBody,
  type OfferField,
  type OfferForm,
  positiveMinor,
} from '../../lib/offers';
import { useHydrated } from '../../lib/use-hydrated';
import { formatInZone } from '../../lib/zoned-time';
import { getCatalog } from '../../server/catalog.functions';
import {
  createOffer,
  listOffers,
  moveOffer,
  raiseOfferBudget,
} from '../../server/offers.functions';

/**
 * The branch's own offers (ADR-0048, T-PROMO-001), for members with `offers.manage`. The store
 * pays for them. The API holds every rule; every figure shown is the API's.
 */
export const Route = createFileRoute('/_authed/stores/$storeId/offers')({
  component: OffersPage,
});

type Offer = components['schemas']['PromotionDto'];
type Move = 'activate' | 'pause' | 'resume' | 'end';
type Action = Move | 'raise';

const offersKey = (storeId: string) => ['offers', storeId] as const;
const TONES = { DRAFT: 'slate', ACTIVE: 'green', PAUSED: 'amber', ENDED: 'red' } as const;

function OffersPage() {
  const t = useT();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const fetchOffers = useServerFn(listOffers);
  const allowed = can('offers.manage');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const offers = useInfiniteQuery({
    queryKey: offersKey(storeId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await fetchOffers({
        data: { storeId, ...(pageParam ? { cursor: pageParam } : {}) },
      });
      if (!r.ok) throw new Error(describe(r.error));
      return r;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: allowed,
    retry: false,
  });

  if (!store.data?.ok) return null;
  if (!allowed) return <Alert>{t.offers.notAllowed}</Alert>;
  const branch = store.data.value;
  const items = offers.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-slate-600">{t.offers.intro}</p>
      {message && (message.ok ? <Notice>{message.text}</Notice> : <Alert>{message.text}</Alert>)}
      <Card title={t.offers.title}>
        {offers.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {offers.isError && <Alert>{offers.error.message || t.offers.loadFailed}</Alert>}
        {offers.data && items.length === 0 && (
          <p className="text-sm text-slate-500">{t.offers.none}</p>
        )}
        <ul className="divide-y divide-slate-100">
          {items.map((offer) => (
            <OfferRow key={offer.id} offer={offer} store={branch} onMessage={setMessage} />
          ))}
        </ul>
        {offers.hasNextPage && (
          <Button
            variant="ghost"
            disabled={offers.isFetchingNextPage}
            onClick={() => void offers.fetchNextPage()}
          >
            {t.offers.loadMore}
          </Button>
        )}
      </Card>
      <NewOffer store={branch} />
    </div>
  );
}

function OfferRow({
  offer,
  store,
  onMessage,
}: {
  offer: Offer;
  store: StoreView;
  onMessage: (message: { ok: boolean; text: string } | null) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const moveFn = useServerFn(moveOffer);
  const raiseFn = useServerFn(raiseOfferBudget);
  const [asked, setAsked] = useState<Action | null>(null);
  const [budget, setBudget] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const { exponent } = store.currency;
  const money = (minor: string) => formatMoney(minor, store.currency);
  const when = (iso: string) => formatInZone(iso, store.timezone, intlLocale(locale));

  const act = useMutation({
    mutationFn: (input: { action: Move } | { action: 'raise'; budgetMinor: string }) => {
      const ref = { storeId: store.id, offerId: offer.id, expectedVersion: offer.version };
      return input.action === 'raise'
        ? raiseFn({ data: { ...ref, budgetMinor: input.budgetMinor } })
        : moveFn({ data: { ...ref, move: input.action } });
    },
    onSuccess: async (result) => {
      setAsked(null);
      setBudget('');
      onMessage(
        result.ok
          ? { ok: true, text: t.offers.done }
          : {
              ok: false,
              text:
                result.error.code === 'VERSION_CONFLICT'
                  ? t.offers.changed
                  : describe(result.error),
            },
      );
      await queryClient.invalidateQueries({ queryKey: offersKey(store.id) });
    },
  });

  // Expired offers keep their status; nothing can be done with them but to end them.
  const actions: Action[] = [
    offer.status === 'DRAFT' ? 'activate' : null,
    offer.status === 'ACTIVE' ? 'pause' : null,
    offer.status === 'PAUSED' && !offer.pausedByStaff ? 'resume' : null,
    offer.status !== 'ENDED' && offer.budgetMinor !== null ? 'raise' : null,
    offer.status !== 'ENDED' ? 'end' : null,
  ].filter((a): a is Action => a !== null);

  const terms =
    offer.discountType === 'PERCENTAGE'
      ? t.offers.percentOff(
          formatMinor(String(offer.rateBps ?? 0), 2).replace(/\.?0+$/, ''),
          offer.maxDiscountMinor ? money(offer.maxDiscountMinor) : null,
        )
      : t.offers.amountOff(money(offer.amountMinor ?? '0'));

  return (
    <li className="space-y-2 py-4" data-testid="offer" data-offer={offer.name}>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">
          <bdi>{locale === 'ar' ? (offer.nameAr ?? offer.name) : offer.name}</bdi>
        </h3>
        <Badge tone={TONES[offer.status as keyof typeof TONES] ?? 'slate'}>
          <span data-testid="offer-status">{t.offers.status[offer.status] ?? offer.status}</span>
        </Badge>
      </div>
      {offer.pausedByStaff && (
        <p className="rounded bg-amber-50 px-3 py-2 text-sm" data-testid="paused-by-staff">
          {t.offers.pausedByStaff}
        </p>
      )}
      <p className="text-sm">
        {[
          terms,
          offer.productIds?.length
            ? t.offers.chosen(offer.productIds?.length ?? 0)
            : t.offers.wholeStore,
          offer.minItemsMinor && t.offers.minItems(money(offer.minItemsMinor)),
          offer.firstOrderOnly && t.offers.firstOrder,
          offer.perCustomerLimit && t.offers.perCustomer(offer.perCustomerLimit),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p className="text-sm text-slate-600">
        <bdi>{t.offers.period(when(offer.startsAt), when(offer.endsAt))}</bdi>
      </p>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {(
          [
            ['reserved', t.offers.reserved, money(offer.reservedMinor)],
            ['spent', t.offers.spent, money(offer.spentMinor)],
            [
              'budget',
              t.offers.budget,
              offer.budgetMinor ? money(offer.budgetMinor) : t.offers.noBudget,
            ],
          ] as const
        ).map(([key, label, value]) => (
          <div key={key} className="flex gap-1">
            <dt className="text-slate-500">{label}:</dt>
            <dd data-testid={`offer-${key}`}>
              <bdi>{value}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {asked ? (
        <div className="space-y-2 rounded-md bg-slate-50 p-3" data-testid="offer-confirm">
          <p className="text-sm">{t.offers.confirm[asked]}</p>
          {asked === 'raise' && (
            <div className="max-w-xs">
              <TextField
                label={t.offers.newBudget(store.currency.code)}
                inputMode="decimal"
                dir="ltr"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                errors={problem ? [problem] : []}
              />
            </div>
          )}
          <div className="flex gap-2">
            <Button
              disabled={!hydrated || act.isPending}
              variant={asked === 'end' ? 'danger' : 'primary'}
              onClick={() => {
                onMessage(null);
                if (asked !== 'raise') return act.mutate({ action: asked });
                const budgetMinor = positiveMinor(budget, exponent);
                setProblem(budgetMinor ? null : t.offers.field.amount);
                if (budgetMinor) act.mutate({ action: 'raise', budgetMinor });
              }}
            >
              {t.offers.yes}
            </Button>
            <Button variant="ghost" onClick={() => setAsked(null)}>
              {t.offers.no}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              key={action}
              variant="ghost"
              className="border border-slate-300"
              disabled={!hydrated}
              onClick={() => {
                setProblem(null);
                setAsked(action);
              }}
            >
              {t.offers[action]}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

function NewOffer({ store }: { store: StoreView }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const createFn = useServerFn(createOffer);
  const catalogFn = useServerFn(getCatalog);
  const [form, setForm] = useState<OfferForm>(emptyOfferForm);
  const [problems, setProblems] = useState<Partial<Record<string, string>>>({});
  const catalog = useQuery({
    queryKey: catalogKey(store.id),
    queryFn: () => catalogFn({ data: { storeId: store.id } }),
    enabled: !form.wholeStore,
  });
  const set = <K extends keyof OfferForm>(key: K, value: OfferForm[K]) =>
    setForm((old) => ({ ...old, [key]: value }));
  const { code, exponent } = store.currency;

  const create = useMutation({
    mutationFn: (offer: Parameters<typeof createFn>[0]['data']['offer']) =>
      createFn({ data: { storeId: store.id, offer } }),
    onSuccess: async (result) => {
      if (result.ok) {
        setForm(emptyOfferForm);
        await queryClient.invalidateQueries({ queryKey: offersKey(store.id) });
        return;
      }
      // A limit's refusal goes next to its field, with the limit itself.
      const next: Record<string, string> = {};
      for (const { field, issue } of result.error.details ?? []) {
        if (!field) continue;
        const limit = result.error.code === 'PROMOTION_OVER_LIMIT' ? limitIn(issue) : null;
        next[field] = !limit
          ? t.offers.field.invalid
          : field === 'rateBps'
            ? t.offers.field.maxPercent(formatMinor(limit, 2).replace(/\.?0+$/, ''))
            : field === 'amountMinor'
              ? t.offers.field.maxAmount(formatMoney(limit, store.currency))
              : field === 'endsAt'
                ? t.offers.field.maxDays(limit)
                : t.offers.field.invalid;
      }
      setProblems(next);
    },
  });

  const errors = (field: OfferField) => {
    const message = problems[field];
    return message ? [message] : [];
  };
  const input = (field: OfferField, key: keyof OfferForm, label: string, type = 'text') => (
    <TextField
      label={label}
      type={type}
      dir={key === 'name' ? 'auto' : 'ltr'}
      {...(key === 'name' ? { maxLength: 80 } : {})}
      value={form[key] as string}
      onChange={(e) => set(key, e.target.value)}
      errors={errors(field)}
    />
  );

  return (
    <Card title={t.offers.create.title}>
      <form
        className="space-y-4"
        noValidate
        data-testid="new-offer"
        onSubmit={(e) => {
          e.preventDefault();
          const made = offerBody(form, { exponent, timeZone: store.timezone, now: new Date() });
          if (!made.ok) {
            setProblems(
              Object.fromEntries(
                Object.entries(made.problems).map(([field, p]) => [field, t.offers.field[p]]),
              ),
            );
            return;
          }
          setProblems({});
          create.mutate(made.body);
        }}
      >
        <p className="text-sm text-slate-600">{t.offers.create.fixedTerms}</p>
        <div className="grid gap-4 md:grid-cols-2">
          {input('name', 'name', t.offers.create.name)}
          <TextField
            label={t.offers.create.nameAr}
            dir="rtl"
            maxLength={80}
            value={form.nameAr}
            onChange={(e) => set('nameAr', e.target.value)}
          />
          <SelectField
            label={t.offers.create.type}
            value={form.discountType}
            onChange={(e) => set('discountType', e.target.value as OfferForm['discountType'])}
          >
            <option value="PERCENTAGE">{t.offers.create.percentage}</option>
            <option value="FIXED">{t.offers.create.fixed}</option>
          </SelectField>
          {form.discountType === 'PERCENTAGE' ? (
            <>
              {input('rateBps', 'percent', t.offers.create.percent)}
              {input('maxDiscountMinor', 'maxDiscount', t.offers.create.maxDiscount(code))}
            </>
          ) : (
            input('amountMinor', 'amount', t.offers.create.amount(code))
          )}
          <SelectField
            label={t.offers.create.applies}
            value={form.wholeStore ? 'all' : 'chosen'}
            onChange={(e) => set('wholeStore', e.target.value === 'all')}
          >
            <option value="all">{t.offers.wholeStore}</option>
            <option value="chosen">{t.offers.create.productsPick}</option>
          </SelectField>
          {input('minItemsMinor', 'minItems', t.offers.create.minItems(code))}
          {input('startsAt', 'startsAt', t.offers.create.startsAt, 'datetime-local')}
          {input('endsAt', 'endsAt', t.offers.create.endsAt, 'datetime-local')}
          {input('budgetMinor', 'budget', t.offers.create.budget(code))}
          {input('perCustomerLimit', 'perCustomer', t.offers.create.perCustomer)}
        </div>
        <p className="text-xs text-slate-500">{t.offers.create.timezone(store.timezone)}</p>
        {!form.wholeStore && (
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium">{t.offers.create.productsPick}</legend>
            {catalog.data?.ok &&
              catalog.data.value
                .flatMap((c) => c.products)
                .map((p) => (
                  <label key={p.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.productIds.includes(p.id)}
                      onChange={(e) =>
                        set(
                          'productIds',
                          e.target.checked
                            ? [...form.productIds, p.id]
                            : form.productIds.filter((id) => id !== p.id),
                        )
                      }
                    />
                    <bdi>{p.name}</bdi>
                  </label>
                ))}
            {errors('productIds').map((message) => (
              <p key={message} className="text-xs text-red-600">
                {message}
              </p>
            ))}
          </fieldset>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.firstOrderOnly}
            onChange={(e) => set('firstOrderOnly', e.target.checked)}
          />
          {t.offers.create.firstOrder}
        </label>
        {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
        {create.data?.ok && <Notice>{t.offers.create.saved}</Notice>}
        <Button type="submit" disabled={!hydrated || create.isPending}>
          {t.offers.create.submit}
        </Button>
      </form>
    </Card>
  );
}
